import { corners } from './corners'
import { usePrompt } from './prompts'
import { chatFrame } from './chatLayout'
import { ComputerChatHeader, useComputerDock, useComputerRuntime } from './computerChat'
import { MotionPress } from './phoneMotion'
import { routesOf } from '../core/devices'
import { errorCode, formatAgentName } from '../core/decode'
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import {
  AccessibilityInfo,
  Animated,
  FlatList,
  Share,
  Keyboard,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native'
import { FocusablePressable as Pressable } from './gestures'
import { useFocusEffect, useIsFocused } from '@react-navigation/native'
import { projectWelcome } from './adaptive'
import { ProjectSuggestions, StarterList, useStarterPrompts } from './projectSuggestions'
import { desktopThreadFilter, starterTarget } from './desktopStart'
import { desktopStarters, type StarterSeed } from './starterPrompts'
import { desktopSeed, type ProjectSeed } from './projectBrief'
import * as Clipboard from 'expo-clipboard'
import { Smartphone } from 'lucide-react-native'
import { usePhoneSwitch } from './phoneContext'
import { ReplyBar } from './replyBar'
import { MessageSelectQuoteSheet } from './messageSelectQuote'
import { ChatPaper, ChatGreeting, LivingBot } from './chatWelcome'
import {
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  CornerUpLeft,
  Cpu,
  FolderOpen,
  FileDiff,
  FileText,
  Files,
  Folder,
  FolderGit2,
  Globe,
  Info,
  ListPlus,
  MessageCircle,
  MessageSquareQuote,
  Pencil,
  RefreshCw,
  RotateCcw,
  ScanText,
  Square,
  Target,
  Terminal,
  Users,
  X,
  Zap,
} from 'lucide-react-native'
import {
  mobile,
  type AgentHandoff,
  type Artifact,
  type Bot,
  type CompactionMarker,
  type Host,
  type HtmlRenderRef,
  type Message,
  type Pending,
  type Subagent,
} from '../core'
import { canUseDock, workspaceAccess } from '../development/diff'
import { stage } from '../stage'
import {
  Button,
  DelayedSpinner,
  Empty,
  IconButton,
  READING_MAX_WIDTH,
  RevealMotion,
  Row,
  Section,
  Sheet,
  SurfaceCard,
  Txt,
  botTint,
  easedBackdropGradient,
  styles,
  touch,
  useKit,
  useLayoutMetrics,
  usePresence,
  usePress,
  useRotation,
  useScalePress,
} from './kit'
import {
  HostAction,
  Loading,
  RunStatus,
  join,
  problem,
  source,
  stamp,
  useAction,
  useDirectory,
  useFlow,
  useLoad,
  type Page,
} from './flow'
import { relevantQuestions } from './routes'
import { useTimeline } from './timelineView'
import { parseBotTurn, unwrapCodexQuestionReply } from './botTurn'
import {
  extractInlineArtifactIds,
  extractWorkRequestTarget,
  partitionTurnTools,
  synthesizeAutoWorkReply,
  type McpActionReceiptData,
} from './mcpReceipts'
import {
  buildDelegationTaskIndex,
  dedupeInlineSubagentSegments,
  dedupeTurnReceipts,
  formatDelegationSummaryCounts,
  hasNativeSubagentMessages,
  isDelegationLive,
  summarizeDelegations,
} from './delegationUi'
import {
  AgentHandoffDivider,
  BotTurnTimelineItem,
  BotWorkReplyReceiptPill,
  CenteredSubagentNoticePill,
  DegradedWarningBanner,
  ForkOriginDivider,
  HandoffNoticeBanner,
  InlineSubagentSegmentPill,
  InlineUserSteerBubble,
  InterruptionDivider,
  McpActionReceiptRow,
  TurnModelDivider,
} from './centeredTimeline'
import { stripPreviewMarkdown } from './catalog'
import {
  formatDurationMs,
  formatSubagentStatus,
  isSystemOrSubagentNotice,
  normalizeSubagentStatus,
  parseSubagentNotice,
  stripUserRuntimeEnvelope,
  type ParsedSubagentNotice,
  type ParsedTaskResult,
  type SubagentTaskStatus,
} from './subagentNotice'
import { useElapsed } from './motionClock'
import { JumpToLatest } from './jumpToLatest'
import { Reply, ReplyArtifactsContext, ReplyFileHandlerContext, ReplyImageContext } from './reply'
import { FilePreviewSheet } from './filePreviewSheet'
import { ArtifactStrip, AttachmentImageTile, InlineHtmlRenderCard, isImageName } from './richMedia'
import {
  CompactionDivider,
  ContextUsageCard,
  ConversationLifecycleRows,
  ConversationRenameSheet,
  GoalSetupSheet,
  RuntimePickerSheet,
  SubagentHubSheet,
  WorkProgressStrip,
  type NativeSubagentEntry,
} from './conversationWorkState'
import type { FileLink } from './markdown'
import { Question } from './interaction'
import {
  EMPTY_COMPACTIONS_MAP,
  EMPTY_HANDOFFS_MAP,
  computeInvertedRowLayouts,
  formatEffortLabel,
  formKey,
  groupCompactionsByMessageId,
  groupHandoffsByMessageId,
  requestKey,
  requestSelection,
  resolveBotTurnHeaderMode,
  resolveConversationBot,
  shortModelLabel,
  type InvertedRowLayout,
} from './conversationLayout'
import { Composer, ComposerPopoverContext } from './composer'
import { segmentUserMessageTokens } from './composerTokens'
import { draftText, fillLiveStarter, flushLiveDraft, quoteIntoLiveDraft, replaceLiveDraft } from './draft'
import { shouldUpdateViewportState } from './keyboardMath'
import { useKeyboardOpen } from './keyboardView'
import { composeState } from './composition'
import {
  beginLocalSend,
  createClientMessageId,
  endLocalSend,
  extractDeliveryIssues,
  getLocalOutbox,
  isPausedDraft,
  localOutboxScope,
  partitionTimelineSubagents,
  projectOptimisticTimeline,
  settleLocalSend,
  subscribeLocalOutbox,
  type MessageDeliveryIssue,
} from './optimisticTimeline'
import {
  acknowledgeRestoredFollowUps,
  canEnqueueFollowUp,
  canInjectFollowUp,
  deviceFollowUpScope,
  editableFollowUp,
  enqueueFollowUp,
  offerFollowUp,
  pauseFollowUp,
  readyFollowUp,
  reconcileFollowUps,
  getQueuedFollowUps,
  moveQueuedFollowUp,
  removeQueuedFollowUp,
  requeueFrontFollowUp,
  restoreFollowUp,
  subscribeFollowUpQueue,
  type ActiveTurnSendMode,
  type QueuedFollowUp,
} from './followUpQueue'
import { BotFace, resolveBotColor } from './home'
import {
  buildInterleavedTurnBlocks,
  deriveTurnActivity,
  isToolActive,
  shouldLoadOlderHistory,
  type TurnActivity,
} from './streamMotion'
import { usePacedText } from './usePacedText'
export { buildInterleavedTurnBlocks } from './streamMotion'
import {
  ChatSkeleton,
  FirstTokenHandoff,
  LiveTurnIndicator,
  OlderHistorySkeleton,
  StreamEntryMotion,
  ThinkingOrb,
  ConversationSyncPill,
  useMotionActive,
} from './chatLoading'
import { TurnWorkLog } from './turnWorkLog'
import { isTransientSyncError } from './localStability'
import { useOptimisticChatRuntime } from './useLocalStability'

type ChatPage = Extract<Page, { name: 'chat' }>

function useDelayedFlag(active: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!active) {
      setShown(false)
      return
    }
    const timer = setTimeout(() => setShown(true), delayMs)
    return () => clearTimeout(timer)
  }, [active, delayMs])
  return active && shown
}

const InlineDeliveryIssue = memo(function InlineDeliveryIssue({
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
      <View style={[styles.row, { alignSelf: 'flex-end', gap: 8, paddingTop: 4, minHeight: 24, maxWidth: '100%' }]}>
        <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ fontSize: 11.5, color: c.muted, flexShrink: 1, minWidth: 0 }}>
          {t('待连接发送', 'Queued offline')}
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
            style={({ pressed }) => ({ opacity: busy ? 0.45 : pressed ? 0.65 : 1, flexShrink: 0 })}
          >
            <Txt kind="meta" numberOfLines={1} style={{ fontSize: 11.5, fontWeight: '600', color: c.accent }}>
              {t('撤回', 'Undo')}
            </Txt>
          </Pressable>
        )}
      </View>
    )
  }
  const paused = issue.delivery.state === 'paused'
  return (
    <View style={[styles.row, { alignSelf: 'flex-end', gap: 10, paddingTop: 4, minHeight: 24, maxWidth: '100%' }]}>
      <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ fontSize: 11.5, fontWeight: '500', color: c.danger, flexShrink: 1, minWidth: 0 }}>
        {paused ? t('已暂停 · 等待确认', 'Paused · Needs review') : t('未送达', 'Not delivered')}
      </Txt>
      {writable && !isPausedDraft(issue.delivery) && (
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
              {paused ? t('继续编辑', 'Review') : t('移回输入框', 'Edit in input')}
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

const DeliverableDiffCard = memo(function DeliverableDiffCard({ onPress }: { onPress: () => void }) {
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
            borderRadius: corners.field,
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
              borderRadius: corners.icon,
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

// The compact row is shared with mobile chat. Popovers only mount on demand.
function ComputerReplyBar({
  message,
  quote,
  select,
}: {
  message: Message
  quote?: () => void
  select?: () => void
}) {
  const { t, notice } = useKit()
  const toPhone = usePhoneSwitch()
  const actions = ['copy', 'share']
  if (quote) actions.push('quote')
  if (select) actions.push('selectText')
  if (toPhone) actions.push('toPhone')
  function act(key: string, text: string) {
    switch (key) {
      case 'quote':
        return quote?.()
      case 'selectText':
        return select?.()
      case 'toPhone':
        return toPhone?.(text)
      case 'share':
        void Share.share({ message: text }).catch(() => notice(t('无法分享', 'Could not share')))
        return
      case 'copy':
        void Clipboard.setStringAsync(text).catch(() => notice(t('复制失败', 'Could not copy')))
    }
  }
  return (
    <ReplyBar
      desktop
      turn={{ recordId: message.id, prompt: '' }}
      usage={message.replyUsage}
      result={message.content}
      actions={actions}
      busy={false}
      click={act}
    />
  )
}

const CopyFeedbackButton = memo(function CopyFeedbackButton({ text, label }: { text: string; label: string }) {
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

function subagentStatusVisual(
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

const subagentCardStyles = StyleSheet.create({
  card: {
    borderRadius: corners.field,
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
    borderRadius: corners.icon,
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
    minWidth: 0,
    gap: 6,
  },
  title: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: '600',
    flexShrink: 1,
    minWidth: 0,
  },
  badge: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: corners.pill,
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
    borderRadius: corners.inset,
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
    borderRadius: corners.pill,
  },
  cancelPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 26,
    paddingHorizontal: 8,
    borderRadius: corners.pill,
    borderCurve: 'continuous',
  },
  openThreadPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 26,
    paddingHorizontal: 8,
    borderRadius: corners.pill,
    borderCurve: 'continuous',
  },
})

const SubagentResultCard = memo(function SubagentResultCard({ result }: { result: ParsedTaskResult }) {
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

const SubagentNoticeRow = memo(function SubagentNoticeRow({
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
  compactions,
  handoffs,
  delegationIndex,
  onOpenConversation,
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
  compactions?: readonly CompactionMarker[]
  handoffs?: readonly AgentHandoff[]
  delegationIndex?: ReadonlyMap<string, Subagent>
  onOpenConversation?: (conversationId: string, focusMessageId?: string, targetHostId?: string) => void
}) {
  const { c, t, zh } = useKit()

  if (parsed.kind === 'system_notice' && parsed.variant === 'hidden_context') {
    return null
  }

  const matchedDelegations: Subagent[] = []
  const unrepresentedResults: ParsedTaskResult[] = []
  if (parsed.kind === 'task_results') {
    for (const res of parsed.results) {
      const hit =
        (res.jobId ? delegationIndex?.get(res.jobId) : undefined) ??
        delegationIndex?.get(res.id)
      if (hit) matchedDelegations.push(hit)
      else unrepresentedResults.push(res)
    }
  }
  const collapseDelegationWake =
    parsed.kind === 'task_results' &&
    matchedDelegations.length > 0 &&
    unrepresentedResults.length === 0 &&
    !parsed.note

  const isCenteredPill = parsed.kind !== 'task_results' || collapseDelegationWake

  const rowContainerStyle = isCenteredPill
    ? {
        marginHorizontal: highlight ? 8 : 0,
        paddingTop: hasTimestamp ? 0 : Math.min(gap, 8),
        paddingBottom: highlight ? 6 : 0,
        borderRadius: highlight ? corners.field : 0,
        borderCurve: 'continuous' as const,
        backgroundColor: highlight ? c.soft : undefined,
      }
    : {
        marginHorizontal: highlight ? 8 : 0,
        paddingHorizontal: highlight ? 8 : 16,
        paddingTop: hasTimestamp ? 0 : gap,
        paddingBottom: highlight ? 8 : 0,
        gap: 8,
        borderRadius: highlight ? corners.field : 0,
        borderCurve: 'continuous' as const,
        backgroundColor: highlight ? c.soft : undefined,
      }

  let content: ReactNode
  if (parsed.kind === 'task_results' && collapseDelegationWake) {
    const first = matchedDelegations[0]!
    const singleThreadId = matchedDelegations.length === 1 ? first.threadId : undefined
    const label =
      matchedDelegations.length === 1
        ? first.name
        : t(`${matchedDelegations.length} 项子任务`, `${matchedDelegations.length} tasks`)
    const summaryBody = parsed.results
      .map((r, i) => {
        const name = matchedDelegations[i]?.name || r.label || r.id
        const detail = r.error || r.output || r.abortReason || ''
        return detail ? `${name}\n${detail}` : name
      })
      .filter(Boolean)
      .join('\n\n')
    content = (
      <CenteredSubagentNoticePill
        kind="delegation_wake"
        taskId={label}
        body={summaryBody}
        onOpenThread={
          singleThreadId && onOpenConversation
            ? () => onOpenConversation(singleThreadId)
            : undefined
        }
      />
    )
  } else if (parsed.kind === 'task_results') {
    const visibleResults = unrepresentedResults.length > 0 ? unrepresentedResults : parsed.results
    content = (
      <View style={{ gap: 8 }}>
        {visibleResults.length > 1 && (
          <View style={subagentCardStyles.batchHeader}>
            <Cpu size={13} strokeWidth={1.85} color={c.muted} />
            <Txt kind="meta" style={{ fontSize: 12, fontWeight: '500', color: c.muted }}>
              {zh
                ? `${visibleResults.length} 个后台任务结果`
                : `${visibleResults.length} background job results`}
            </Txt>
          </View>
        )}
        {visibleResults.map((res, idx) => (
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
    content = (
      <CenteredSubagentNoticePill
        kind="irc_message"
        from={parsed.from}
        progress={parsed.progress}
        body={parsed.body}
      />
    )
  } else if (parsed.kind === 'delegation_wake') {
    const matched = parsed.taskId ? delegationIndex?.get(parsed.taskId) : undefined
    const targetThreadId = matched?.threadId || parsed.threadId
    content = (
      <CenteredSubagentNoticePill
        kind="delegation_wake"
        taskId={matched?.name || parsed.taskId}
        waitingForAnswer={parsed.waitingForAnswer}
        body={parsed.body}
        onOpenThread={
          targetThreadId && onOpenConversation
            ? () => onOpenConversation(targetThreadId)
            : undefined
        }
      />
    )
  } else {
    content = (
      <CenteredSubagentNoticePill
        kind="system_notice"
        variant={parsed.variant}
        body={parsed.body}
      />
    )
  }

  return (
    <StreamEntryMotion animate={animateEntry} fromUser={fromUser}>
      {timestampDivider}
      <View style={rowContainerStyle}>
        {content}
        {deliveryIssue && (
          <View style={isCenteredPill ? { paddingHorizontal: 16 } : undefined}>
            <InlineDeliveryIssue hostKey={hostId} writable={writable} issue={deliveryIssue} />
          </View>
        )}
      </View>
      {compactions?.map((marker) => (
        <CompactionDivider key={marker.id} marker={marker} />
      ))}
      {handoffs?.map((ho, idx) => (
        <AgentHandoffDivider key={`${ho.afterMessageId}-${idx}`} handoff={ho} />
      ))}
    </StreamEntryMotion>
  )
})

const bubbleBase = chatFrame.userBubble
const bubbleUnwrapped = {
  ...bubbleBase,
  alignSelf: 'flex-end',
  maxWidth: chatFrame.bubbleWidth,
} as const

const LiveTurnActivityContext = createContext<TurnActivity | undefined>(undefined)

function StreamingTurnIndicators({
  since,
  botInk,
  leading,
  divider = false,
  waitingForFirstToken,
  waitingAfterTools,
  hasReasoning,
}: {
  since: number
  botInk?: string
  leading?: ReactNode
  divider?: boolean
  waitingForFirstToken: boolean
  waitingAfterTools: boolean
  hasReasoning: boolean
}) {
  const { c, t } = useKit()
  const liveActivity = useContext(LiveTurnActivityContext)
  const specialPhase =
    liveActivity &&
    (liveActivity.phase === 'retry' ||
      liveActivity.phase === 'compacting' ||
      liveActivity.phase === 'connecting')
  const showFirstTokenWait = waitingForFirstToken && (!hasReasoning || !!specialPhase)
  if (!showFirstTokenWait && !waitingAfterTools) return null
  const waitColor =
    liveActivity?.phase === 'retry'
      ? c.warning
      : liveActivity?.phase === 'compacting' || liveActivity?.phase === 'connecting'
        ? c.indigo
        : (botInk ?? c.accent)
  if (showFirstTokenWait) {
    return (
      <LiveTurnIndicator
        label={specialPhase ? liveActivity!.label : t('正在思考', 'Thinking')}
        detail={specialPhase ? liveActivity?.detail : undefined}
        since={since}
        retryAtMs={specialPhase ? liveActivity?.retryAtMs : undefined}
        color={waitColor}
        compact
        leading={leading}
        divider={divider}
      />
    )
  }
  return (
    <LiveTurnIndicator
      label={specialPhase ? liveActivity!.label : t('正在整理回复', 'Composing reply')}
      detail={specialPhase ? liveActivity?.detail : undefined}
      since={since}
      retryAtMs={specialPhase ? liveActivity?.retryAtMs : undefined}
      color={waitColor}
      compact
      leading={leading}
      divider={divider}
    />
  )
}

const StreamingPacedReply = memo(function StreamingPacedReply({
  content,
  streaming,
}: {
  content: string
  streaming: boolean
}) {
  const paced = usePacedText(content, streaming)
  return <Reply body={paced} streaming={streaming} />
})

/**
 * Isolates 30ms streaming character pacing inside a memoized leaf so live token
 * pacing only re-renders `<Reply>` instead of the entire `MessageRow`, while
 * historical non-streaming rows skip pacing hooks and effects completely.
 */
const PacedReply = memo(function PacedReply({
  content,
  streaming,
}: {
  content: string
  streaming: boolean
}) {
  const everStreamedRef = useRef(streaming)
  if (streaming) everStreamedRef.current = true
  if (!everStreamedRef.current) {
    return <Reply body={content} streaming={false} />
  }
  return <StreamingPacedReply content={content} streaming={streaming} />
})

const EMPTY_TOOLS: NonNullable<Message['tools']> = []
const EMPTY_RECEIPTS: readonly { toolId: string; receipt: McpActionReceiptData }[] = []
const EMPTY_HTML_RENDERS: HtmlRenderRef[] = []
const EMPTY_ARTIFACTS: Artifact[] = []
const EMPTY_TASK_RUN_HINTS: ReadonlyMap<string, { taskName?: string; trigger?: string }> = new Map()
const scheduleRunHintCache = new Map<string, Map<string, { taskName: string; trigger?: string }>>()
const MAINTAIN_VISIBLE_POSITION = { minIndexForVisible: 0 } as const

const chatStyles = StyleSheet.create({
  bubbleBodyBase: { gap: 8 },
  wideBubbleMax: { maxWidth: 540 },
  delegationList: { gap: 8 },
  botTurnHeaderWrap: { marginBottom: 2 },
  botTurnHeaderRow: { gap: 7, minHeight: 30, paddingVertical: 3 },
  botTurnHeaderName: { fontSize: 13.5, lineHeight: 19, fontWeight: '500', flexShrink: 1, minWidth: 0 },
  botTurnDivider: { height: 1, marginTop: 5 },
  timestampDivider: { alignItems: 'center', paddingTop: 22, paddingBottom: 12 },
  timestampDividerFirst: { alignItems: 'center', paddingTop: 8, paddingBottom: 12 },
  timestampDividerText: { fontSize: 11.5, lineHeight: 15, fontVariant: ['tabular-nums'], opacity: 0.78 },
  assistantFooter: { gap: 2, paddingTop: 4, minHeight: 28 },
  userPressable: { alignSelf: 'flex-end', maxWidth: chatFrame.bubbleWidth },
  userPressablePressed: { opacity: 0.9 },
  rowHighlighted: {
    marginHorizontal: 8,
    paddingHorizontal: 8,
    paddingBottom: 8,
    borderRadius: corners.field,
    borderCurve: 'continuous',
  },
  rowPlain: { paddingHorizontal: chatFrame.gutter },
  rowUserPlain: { paddingHorizontal: chatFrame.gutter },
  rowUserHighlighted: {
    marginHorizontal: 8,
    paddingHorizontal: 8,
    paddingBottom: 8,
    borderRadius: corners.field,
    borderCurve: 'continuous',
  },
  attachmentsStack: { gap: 6 },
  attachmentsWrap: { gap: 8 },
  fileAttachmentRow: { alignSelf: 'flex-start', gap: 6, paddingVertical: 3 },
  fileAttachmentLabel: { flexShrink: 1, fontWeight: '500' },
  flex1: { flex: 1 },
})

const messageKeyExtractor = (m: Message) => m.id

const MessageAttachments = memo(function MessageAttachments({
  attachments,
  hostId,
  id,
  online,
  onOpenFile,
  onOpenMemoryAttachment,
}: {
  attachments: NonNullable<Message['attachments']>
  hostId: string
  id: string
  online: boolean
  onOpenFile: (link: FileLink) => void
  onOpenMemoryAttachment?: (att: { name: string; content: string }) => void
}) {
  const { c, feedback } = useKit()
  const { imgAtts, fileAtts } = useMemo(() => {
    const imgs: NonNullable<Message['attachments']> = []
    const files: NonNullable<Message['attachments']> = []
    for (let i = 0; i < attachments.length; i++) {
      const f = attachments[i]!
      if (isImageName(f.name, f.mimeType) && !!f.path && !f.path.startsWith('memory://')) imgs.push(f)
      else files.push(f)
    }
    return { imgAtts: imgs, fileAtts: files }
  }, [attachments])

  return (
    <View style={chatStyles.attachmentsStack}>
      {imgAtts.length > 0 && (
        <View style={[styles.wrap, chatStyles.attachmentsWrap]}>
          {imgAtts.map((f, i) => (
            <AttachmentImageTile
              key={`${f.path || f.name}-${i}`}
              hostId={hostId}
              conversationId={id}
              name={f.name}
              path={f.path}
              online={online}
              size={imgAtts.length === 1 ? 168 : 112}
            />
          ))}
        </View>
      )}
      {fileAtts.map((f, i) => {
        const isMemory = Boolean(f.path?.startsWith('memory://'))
        const canOpenMemory = isMemory && Boolean(f.content && onOpenMemoryAttachment)
        const canOpenDisk = !isMemory && Boolean(f.path)
        const clickable = canOpenMemory || canOpenDisk
        return (
          <Pressable
            key={`${f.path || f.name}-${i}`}
            disabled={!clickable}
            accessibilityRole={clickable ? 'button' : 'text'}
            onPress={() => {
              if (canOpenMemory && f.content) {
                feedback('select')
                onOpenMemoryAttachment?.({ name: f.name, content: f.content })
                return
              }
              if (!canOpenDisk || !f.path) return
              feedback('select')
              onOpenFile({
                label: f.name,
                path: f.path,
                displayName: f.name,
                isDir: f.mimeType === 'folder',
                rawTarget: f.path,
              })
            }}
            style={({ pressed }) => [
              styles.row,
              chatStyles.fileAttachmentRow,
              pressed ? { opacity: 0.6 } : undefined,
            ]}
          >
            {f.mimeType === 'folder' ? (
              <Folder size={15.5} strokeWidth={1.85} color={clickable ? c.accent : c.muted} />
            ) : (
              <FileText size={15.5} strokeWidth={1.85} color={clickable ? c.accent : c.muted} />
            )}
            <Txt
              kind="label"
              selectable={!clickable}
              numberOfLines={1}
              style={[chatStyles.fileAttachmentLabel, { color: clickable ? c.accent : c.muted }]}
            >
              {f.name}
            </Txt>
          </Pressable>
        )
      })}
    </View>
  )
})

const BotTurnHeader = memo(function BotTurnHeader({ bot, working }: { bot: Bot; working?: boolean }) {
  const { c } = useKit()
  return (
    <View style={chatStyles.botTurnHeaderWrap}>
      <View style={[styles.row, chatStyles.botTurnHeaderRow]}>
        {working ? <LivingBot size={22} working><BotFace bot={bot} size={20} /></LivingBot> : <BotFace bot={bot} size={20} />}
        <Txt
          kind="meta"
          numberOfLines={1}
          ellipsizeMode="tail"
          style={[chatStyles.botTurnHeaderName, { color: c.muted }]}
        >
          {bot.name}
        </Txt>
      </View>
      <View
        pointerEvents="none"
        style={[chatStyles.botTurnDivider, { backgroundColor: c.border }]}
      />
    </View>
  )
})

const MessageRow = memo(function MessageRow({
  m,
  prevChronologicalMessage,
  highlight,
  hostId,
  hostLabel,
  currentHost,
  hosts,
  id,
  online,
  writable,
  bot,
  bots,
  botInk,
  wideBubble,
  deliveryIssue,
  delegations,
  delegationIndex,
  compactions,
  handoffs,
  taskRunHint,
  isTrailingUser,
  hasActiveRun,
  showProgress,
  showTimestamp,
  isFirstChronological,
  gap,
  animateEntry,
  onOpenTools,
  onOpenFile,
  onOpenMemoryAttachment,
  onOpenConversation,
  onOpenSubagentHub,
  onSendPrompt,
  onQuote,
  onSelectText,
  onOpenActions,
}: {
  m: Message
  prevChronologicalMessage?: Message
  highlight: boolean
  hostId: string
  hostLabel: string
  currentHost?: Host
  hosts?: readonly Host[]
  id: string
  online: boolean
  writable: boolean
  bot?: Bot
  bots?: readonly Bot[]
  botInk?: string
  wideBubble: boolean
  deliveryIssue?: MessageDeliveryIssue
  delegations?: readonly Subagent[]
  delegationIndex?: ReadonlyMap<string, Subagent>
  compactions?: readonly CompactionMarker[]
  handoffs?: readonly AgentHandoff[]
  taskRunHint?: { taskName?: string; trigger?: string }
  isTrailingUser?: boolean
  hasActiveRun?: boolean
  showProgress: boolean
  showTimestamp: boolean
  isFirstChronological: boolean
  gap: number
  animateEntry: boolean
  onOpenTools: (initial: 'files' | 'diff', diffId?: string) => void
  onOpenFile: (link: FileLink) => void
  onOpenMemoryAttachment?: (att: { name: string; content: string }) => void
  onOpenConversation?: (conversationId: string, focusMessageId?: string, targetHostId?: string) => void
  onOpenSubagentHub?: (agentId?: string) => void
  onSendPrompt?: (prompt: string) => void
  onQuote?: (content: string) => void
  onSelectText?: (message: Message) => void
  onOpenActions?: (message: Message) => void
}) {
  const { c, dark, t, feedback, reduceMotion } = useKit()
  const [expanded, expand] = useState(false)
  const userToggledRef = useRef(false)
  const wasStreamingRef = useRef(!!m.streaming)
  const hadWaitingPhaseRef = useRef(Boolean(m.role !== 'user' && m.streaming && !m.content))
  const user = m.role === 'user'
  const partitionedTools = useMemo(() => (user ? null : partitionTurnTools(m.tools)), [user, m.tools])
  const workTools = partitionedTools?.workTools ?? EMPTY_TOOLS
  const activeTools = useMemo(() => {
    if (!workTools.length) return EMPTY_TOOLS
    const out = workTools.filter(isToolActive)
    return out.length ? out : EMPTY_TOOLS
  }, [workTools])
  const htmlRenders = useMemo(() => {
    if (!m.tools?.length) return EMPTY_HTML_RENDERS
    let seen: Set<string> | undefined
    let out: HtmlRenderRef[] | undefined
    for (const tool of m.tools) {
      const hr = tool.htmlRender
      if (hr) {
        seen ??= new Set()
        if (!seen.has(hr.attachmentId)) {
          seen.add(hr.attachmentId)
          out ??= []
          out.push(hr)
        }
      }
    }
    return out ?? EMPTY_HTML_RENDERS
  }, [m.tools])
  const inlineArtifactIds = useMemo(() => {
    if (user) return undefined
    const parts: string[] = []
    if (m.content) parts.push(m.content)
    if (partitionedTools?.sendToUserTexts.length) {
      for (const s of partitionedTools.sendToUserTexts) parts.push(s.text)
    }
    if (m.segments?.length) {
      for (const seg of m.segments) {
        if (seg.kind === 'text' && seg.text) parts.push(seg.text)
      }
    }
    const combined = parts.join('\n\n')
    const ids = extractInlineArtifactIds(combined)
    return ids.size ? ids : undefined
  }, [user, m.content, m.segments, partitionedTools?.sendToUserTexts])
  const allArtifacts = useMemo(() => {
    if (!m.artifacts?.length && !m.tools?.length) return EMPTY_ARTIFACTS
    let seen: Set<string> | undefined
    let out: Artifact[] | undefined
    const push = (list?: Artifact[]) => {
      if (!list?.length) return
      for (const a of list) {
        if (a.id && inlineArtifactIds?.has(a.id)) continue
        const key = a.id || a.path || a.name
        seen ??= new Set()
        if (seen.has(key)) continue
        seen.add(key)
        out ??= []
        out.push(a)
      }
    }
    push(m.artifacts)
    if (m.tools?.length) {
      for (const tool of m.tools) push(tool.artifacts)
    }
    return out ?? EMPTY_ARTIFACTS
  }, [m.artifacts, m.tools, inlineArtifactIds])
  const event = useMemo(
    () =>
      user
        ? parseBotTurn(m.content, t, {
            botDirectMessage: m.botDirectMessage,
            scheduledRun: m.scheduledRun,
            taskRunHint,
          })
        : undefined,
    [m.content, m.botDirectMessage, m.scheduledRun, taskRunHint, user, t],
  )
  const subagentNotice = useMemo(
    () =>
      event
        ? undefined
        : parseSubagentNotice(m.content, {
            id: m.id,
            role: m.role,
            delegationTaskId: m.delegationTaskId,
            ircMessage: m.ircMessage,
          }),
    [event, m.content, m.id, m.role, m.delegationTaskId, m.ircMessage],
  )
  const displayUserContent = useMemo(
    () => (user && !event && !subagentNotice ? stripUserRuntimeEnvelope(m.content) : m.content),
    [user, event, subagentNotice, m.content],
  )
  const codexQuestionReply = useMemo(
    () => (user && !event && !subagentNotice ? unwrapCodexQuestionReply(displayUserContent) : undefined),
    [user, event, subagentNotice, displayUserContent],
  )
  const replyTargetFallback = useMemo(
    () => (user ? undefined : extractWorkRequestTarget(prevChronologicalMessage)),
    [user, prevChronologicalMessage],
  )
  const autoWorkReply = useMemo(
    () =>
      user
        ? undefined
        : synthesizeAutoWorkReply(prevChronologicalMessage, m, Boolean(partitionedTools?.hasExplicitWorkReply)),
    [user, prevChronologicalMessage, m, partitionedTools?.hasExplicitWorkReply],
  )
  const inlineSubagentSegments = useMemo(() => {
    if (user || !m.segments?.length) return undefined
    const list = m.segments.filter((seg) => seg.kind === 'subagent' && Boolean(seg.subagent))
    if (!list.length) return undefined
    return dedupeInlineSubagentSegments(list, delegations, m.tools)
  }, [user, m.segments, delegations, m.tools])
  const dedupedReceipts = useMemo(
    () => dedupeTurnReceipts(partitionedTools?.receipts ?? EMPTY_RECEIPTS, delegations),
    [partitionedTools?.receipts, delegations],
  )
  const interleavedBlocks = useMemo(
    () => (user || event || subagentNotice ? null : buildInterleavedTurnBlocks(m.segments, workTools, m.reasoning)),
    [user, event, subagentNotice, m.segments, workTools, m.reasoning],
  )
  const botAvatarLeading = useMemo(() => (bot ? <BotFace bot={bot} size={20} /> : undefined), [bot])

  // Auto-collapse tool details once a live streaming turn finishes (unless the
  // user explicitly tapped to inspect them). Avoid global LayoutAnimation here
  // so inverted FlatList cells never jump or overshoot mid-stream.
  useEffect(() => {
    const prev = wasStreamingRef.current
    wasStreamingRef.current = !!m.streaming
    if (prev && !m.streaming && !userToggledRef.current) {
      expand(false)
    }
  }, [m.streaming])

  const toggleTools = useCallback(() => {
    userToggledRef.current = true
    expand((v) => !v)
  }, [])
  const openDiff = useCallback(() => onOpenTools('diff', m.diffId), [onOpenTools, m.diffId])
  const handleQuoteMsg = useCallback(() => onQuote?.(m.content), [onQuote, m.content])
  const handleSelectMsg = useCallback(() => onSelectText?.(m), [onSelectText, m])
  const handleLongPressUser = useCallback(() => {
    feedback('confirm')
    onOpenActions?.(m)
  }, [feedback, onOpenActions, m])

  const timestampLabel = showTimestamp ? stamp(m.createdAt, true) : ''
  const timestampDivider = timestampLabel ? (
    <View style={isFirstChronological ? chatStyles.timestampDividerFirst : chatStyles.timestampDivider}>
      <Txt kind="meta" style={[chatStyles.timestampDividerText, { color: c.muted }]}>
        {timestampLabel}
      </Txt>
    </View>
  ) : null

  if (event)
    return (
      <StreamEntryMotion animate={animateEntry} fromUser>
        {timestampDivider}
        {m.turnModelTransition && <TurnModelDivider turn={m.turnModelTransition} />}
        <View
          style={{
            marginHorizontal: highlight ? 8 : 0,
            paddingTop: timestampLabel ? 0 : Math.min(gap, 8),
            paddingBottom: highlight ? 6 : 0,
            borderRadius: highlight ? corners.field : 0,
            borderCurve: 'continuous',
            backgroundColor: highlight ? c.soft : undefined,
          }}
        >
          <BotTurnTimelineItem
            turn={event}
            ownerBot={bot}
            hostKey={hostId}
            online={online}
            createdAt={m.createdAt}
            bots={bots}
            hosts={hosts}
            currentHost={currentHost}
            isTrailing={Boolean(isTrailingUser)}
            activeRun={Boolean(hasActiveRun)}
            onOpenConversation={onOpenConversation}
          />
          {deliveryIssue && (
            <View style={{ paddingHorizontal: 16 }}>
              <InlineDeliveryIssue hostKey={hostId} writable={writable} issue={deliveryIssue} />
            </View>
          )}
        </View>
        {compactions?.map((marker) => (
          <CompactionDivider key={marker.id} marker={marker} />
        ))}
        {handoffs?.map((ho, idx) => (
          <AgentHandoffDivider key={`${ho.afterMessageId}-${idx}`} handoff={ho} />
        ))}
      </StreamEntryMotion>
    )

  if (subagentNotice)
    return (
      <SubagentNoticeRow
        parsed={subagentNotice}
        highlight={highlight}
        gap={gap}
        timestampDivider={timestampDivider}
        hasTimestamp={Boolean(timestampLabel)}
        animateEntry={animateEntry}
        fromUser={user}
        deliveryIssue={user ? deliveryIssue : undefined}
        hostId={hostId}
        writable={writable}
        compactions={compactions}
        handoffs={handoffs}
        delegationIndex={delegationIndex}
        onOpenConversation={onOpenConversation}
      />
    )

  const totalTools = workTools.length
  const promotedReceipts = dedupedReceipts
  const promotedSendTexts = partitionedTools?.sendToUserTexts ?? []
  const promotedSteers = partitionedTools?.userSteers ?? []
  const hasPromotedItems =
    promotedReceipts.length > 0 ||
    promotedSendTexts.length > 0 ||
    promotedSteers.length > 0 ||
    Boolean(autoWorkReply)
  const hasReasoning = Boolean(!user && m.reasoning?.trim())
  const hasDelegations = Boolean(!user && delegations?.length)
  const hasActiveDelegation = Boolean(delegations?.some((d) => isDelegationLive(d, online, Boolean(hasActiveRun))))
  const hasWorkLogLive =
    !user && !!m.streaming && (activeTools.length > 0 || (!m.content && (hasReasoning || totalTools > 0)))
  const waitingForFirstToken =
    !user && !!m.streaming && !m.content && totalTools === 0 && !hasDelegations && !hasPromotedItems
  const waitingAfterTools =
    !user &&
    !!m.streaming &&
    !m.content &&
    !hasReasoning &&
    totalTools === 0 &&
    hasDelegations &&
    !hasActiveDelegation
  const userWrapped = user && Boolean(onOpenActions)
  const showAssistantActionBar = !user && !m.streaming && Boolean(m.content)
  const showFallbackRunStatus =
    !user &&
    !!m.streaming &&
    showProgress &&
    !m.content &&
    !hasWorkLogLive &&
    !waitingForFirstToken &&
    !waitingAfterTools &&
    !hasPromotedItems
  const showInterrupted = !user && !m.streaming && (m.streamOutcome === 'cancelled' || m.streamOutcome === 'interrupted')
  const hasLeadingWorkLog = Boolean(
    !user && (interleavedBlocks ? interleavedBlocks[0]?.kind === 'work' : hasReasoning || totalTools > 0),
  )
  const isLiveWaitIndicator = Boolean(!user && m.streaming && (waitingForFirstToken || waitingAfterTools))
  const hasVisibleAssistantBody = Boolean(
    !user &&
      (m.content ||
        interleavedBlocks?.length ||
        hasPromotedItems ||
        hasDelegations ||
        inlineSubagentSegments?.length ||
        htmlRenders.length ||
        allArtifacts.length ||
        m.attachments?.length ||
        m.degraded ||
        m.error ||
        m.diffId),
  )
  const botHeaderMode = resolveBotTurnHeaderMode({
    hasBot: Boolean(bot),
    isUser: user,
    hasLeadingWorkLog,
    isLiveWaitIndicator,
    hasVisibleBody: hasVisibleAssistantBody,
  })

  const bubbleBody = (
    <View
      style={[
        chatStyles.bubbleBodyBase,
        user && (userWrapped ? bubbleBase : bubbleUnwrapped),
        user && !userWrapped && wideBubble && chatStyles.wideBubbleMax,
        user && {
          backgroundColor: highlight ? c.softDeep : c.bubble,
          gap: 5,
        },
      ]}
    >
      {user && !!m.botDirectReplyTo && (
        <Txt kind="meta" numberOfLines={1} style={{ fontSize: 11.5, color: c.muted }}>
          {t('回复私聊消息', 'Quoted a private message')}
        </Txt>
      )}
      {botHeaderMode === 'standalone' && bot && <BotTurnHeader bot={bot} working={m.streaming} />}
      {interleavedBlocks ? (
        interleavedBlocks.map((block, idx) =>
          block.kind === 'text' ? (
            idx === 0 ? (
              <FirstTokenHandoff key={block.id} animate={hadWaitingPhaseRef.current}>
                <PacedReply
                  content={block.text}
                  streaming={!!m.streaming && idx === interleavedBlocks.length - 1}
                />
              </FirstTokenHandoff>
            ) : (
              <PacedReply
                key={block.id}
                content={block.text}
                streaming={!!m.streaming && idx === interleavedBlocks.length - 1}
              />
            )
          ) : (
            <TurnWorkLog
              key={block.id}
              reasoning={block.reasoning}
              tools={block.tools}
              streaming={!!m.streaming && (idx === interleavedBlocks.length - 1 || block.tools.some(isToolActive))}
              hasReplyBody={Boolean(m.content)}
              createdAt={m.createdAt}
              color={botInk ?? c.accent}
              leading={botHeaderMode === 'work_log' && idx === 0 ? botAvatarLeading : undefined}
              divider={botHeaderMode === 'work_log' && idx === 0}
              expanded={expanded}
              onToggle={toggleTools}
            />
          ),
        )
      ) : (
        (hasReasoning || totalTools > 0) && (
          <TurnWorkLog
            reasoning={user ? undefined : m.reasoning}
            tools={workTools}
            streaming={!!m.streaming}
            hasReplyBody={Boolean(m.content)}
            createdAt={m.createdAt}
            color={botInk ?? c.accent}
            leading={botHeaderMode === 'work_log' ? botAvatarLeading : undefined}
            divider={botHeaderMode === 'work_log'}
            expanded={expanded}
            onToggle={toggleTools}
          />
        )
      )}
      {!user &&
        promotedSteers.map((entry) => (
          <InlineUserSteerBubble key={entry.toolId} text={entry.payload.text} kind={entry.payload.kind} />
        ))}
      {!user &&
        promotedSendTexts.map((entry) => (
          <Reply key={entry.toolId} body={entry.text} streaming={false} />
        ))}
      {hasDelegations && delegations && (
        <DelegationGroup
          hostKey={hostId}
          hostLabel={hostLabel}
          online={online}
          writable={writable}
          hasActiveRun={Boolean(hasActiveRun)}
          id={id}
          agents={delegations}
          inline
        />
      )}
      {!user && !!inlineSubagentSegments?.length && (
        <View style={{ gap: 2 }}>
          {inlineSubagentSegments.map((seg) => (
            <InlineSubagentSegmentPill
              key={seg.id}
              name={seg.subagent!.name}
              status={seg.subagent!.status}
              isStreaming={!!m.streaming}
              onPress={
                online && onOpenSubagentHub
                  ? () => onOpenSubagentHub(seg.subagent!.agentId)
                  : undefined
              }
            />
          ))}
        </View>
      )}
      {!user && !!m.streaming && (waitingForFirstToken || waitingAfterTools) && (
        <StreamingTurnIndicators
          since={m.createdAt}
          botInk={botInk}
          leading={botHeaderMode === 'live_indicator' ? botAvatarLeading : undefined}
          divider={botHeaderMode === 'live_indicator'}
          waitingForFirstToken={waitingForFirstToken}
          waitingAfterTools={waitingAfterTools}
          hasReasoning={hasReasoning}
        />
      )}
      {!interleavedBlocks &&
        !!displayUserContent &&
        (user ? (
          codexQuestionReply ? (
            <Reply body={codexQuestionReply} streaming={false} />
          ) : (
            <UserMessageBody
              content={displayUserContent}
              selectable={!onOpenActions}
              onOpenFile={stage >= 2 ? onOpenFile : undefined}
            />
          )
        ) : (
          <FirstTokenHandoff animate={hadWaitingPhaseRef.current}>
            <PacedReply content={m.content} streaming={!!m.streaming} />
          </FirstTokenHandoff>
        ))}
      {!user && (promotedReceipts.length > 0 || !!autoWorkReply) && (
        <View style={{ gap: 2, marginHorizontal: -16 }}>
          {promotedReceipts.map((entry) => (
            <McpActionReceiptRow
              key={entry.toolId}
              receipt={entry.receipt}
              ownerBot={bot}
              hostKey={hostId}
              online={online}
              createdAt={m.createdAt}
              bots={bots}
              hosts={hosts}
              currentHost={currentHost}
              isStreaming={!!m.streaming}
              compactStack={promotedReceipts.length > 1 || Boolean(autoWorkReply)}
              replyTargetFallback={replyTargetFallback}
              onOpenConversation={onOpenConversation}
            />
          ))}
          {autoWorkReply && (
            <BotWorkReplyReceiptPill
              receipt={autoWorkReply}
              ownerBot={bot}
              hostKey={hostId}
              online={online}
              createdAt={m.createdAt}
              bots={bots}
              hosts={hosts}
              currentHost={currentHost}
              onOpenConversation={onOpenConversation}
              compactStack={promotedReceipts.length > 0}
            />
          )}
        </View>
      )}
      {!user && !!m.turnModel && !m.streaming && (
        <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ fontSize: 11, color: c.muted, paddingTop: 2 }}>
          {m.turnModel}
        </Txt>
      )}
      {!user &&
        htmlRenders.map((hr) => (
          <InlineHtmlRenderCard
            key={hr.attachmentId}
            hostId={hostId}
            conversationId={id}
            reference={hr}
            online={online}
            onSendPrompt={onSendPrompt}
          />
        ))}
      {allArtifacts.length > 0 && (
        <ArtifactStrip
          hostId={hostId}
          conversationId={id}
          artifacts={allArtifacts}
          online={online}
          onOpenFile={onOpenFile}
        />
      )}
      {!!m.attachments?.length && (
        <MessageAttachments
          attachments={m.attachments}
          hostId={hostId}
          id={id}
          online={online}
          onOpenFile={onOpenFile}
          onOpenMemoryAttachment={onOpenMemoryAttachment}
        />
      )}
      {!user && m.degraded && <DegradedWarningBanner degraded={m.degraded} />}
      {m.error && !m.degraded && (
        <Txt selectable style={{ color: c.danger }}>
          {m.error}
        </Txt>
      )}
      {stage >= 2 && !!m.diffId && <DeliverableDiffCard onPress={openDiff} />}
    </View>
  )

  const assistantActionsRow = (
    <ComputerReplyBar
      message={m}
      quote={onQuote ? handleQuoteMsg : undefined}
      select={onSelectText ? handleSelectMsg : undefined}
    />
  )

  return (
    <StreamEntryMotion animate={animateEntry} fromUser={user}>
      {timestampDivider}
      {user && m.turnModelTransition && <TurnModelDivider turn={m.turnModelTransition} />}
      <View
        style={[
          user
            ? highlight
              ? chatStyles.rowUserHighlighted
              : chatStyles.rowUserPlain
            : highlight
              ? chatStyles.rowHighlighted
              : chatStyles.rowPlain,
          { paddingTop: timestampLabel ? 0 : gap, backgroundColor: highlight ? c.soft : undefined },
        ]}
      >
        {userWrapped ? (
          <Pressable
            delayLongPress={340}
            onLongPress={handleLongPressUser}
            style={({ pressed }) => [
              chatStyles.userPressable,
              wideBubble && chatStyles.wideBubbleMax,
              pressed && chatStyles.userPressablePressed,
            ]}
          >
            {bubbleBody}
          </Pressable>
        ) : (
          bubbleBody
        )}
        {user && deliveryIssue && (
          <InlineDeliveryIssue hostKey={hostId} writable={writable} issue={deliveryIssue} />
        )}
        {showFallbackRunStatus && (
          <View style={[styles.row, chatStyles.assistantFooter]}>
            <RunStatus value="Working" since={m.createdAt} />
          </View>
        )}
        {showAssistantActionBar && assistantActionsRow}
      </View>
      {showInterrupted && <InterruptionDivider />}
      {compactions?.map((marker) => (
        <CompactionDivider key={marker.id} marker={marker} />
      ))}
      {handoffs?.map((ho, idx) => (
        <AgentHandoffDivider key={`${ho.afterMessageId}-${idx}`} handoff={ho} />
      ))}
    </StreamEntryMotion>
  )
})

const UserMessageBody = memo(function UserMessageBody({
  content,
  selectable = true,
  onOpenFile,
}: {
  content: string
  selectable?: boolean
  onOpenFile?: (link: FileLink) => void
}) {
  const { c, dark, feedback } = useKit()
  const segments = useMemo(() => segmentUserMessageTokens(content), [content])
  if (segments.length === 1 && segments[0]?.kind === 'text') {
    return <Txt style={chatFrame.prompt} selectable={selectable}>{content}</Txt>
  }
  const mentionBg = dark ? 'rgba(133, 173, 255, 0.16)' : 'rgba(36, 87, 214, 0.10)'
  const cmdBg = dark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(28, 28, 30, 0.07)'
  return (
    <Txt style={chatFrame.prompt} selectable={selectable}>
      {segments.map((seg, idx) => {
        if (seg.kind === 'text') return seg.text
        if (seg.kind === 'mention') {
          const filePath = seg.filePath
          const tappable = !!filePath && !!onOpenFile
          return (
            <Txt
              key={idx}
              kind="mono"
              onPress={
                tappable
                  ? () => {
                      feedback('select')
                      const lineMatch = filePath.match(/:(\d+)(?::\d+)?$/)
                      const hasLine = Boolean(lineMatch && !/^[A-Za-z]:\d+$/.test(filePath))
                      const cleanPath = hasLine ? filePath.slice(0, lineMatch!.index) : filePath
                      const line = hasLine ? Number(lineMatch![1]) : undefined
                      const trimmed = cleanPath.replace(/[\\/]+$/, '')
                      const displayName = trimmed.slice(trimmed.lastIndexOf('/') + 1) || cleanPath
                      onOpenFile({
                        label: displayName,
                        path: cleanPath,
                        displayName,
                        isDir: /[\\/]$/.test(cleanPath),
                        line: line && Number.isFinite(line) && line > 0 ? line : undefined,
                        rawTarget: filePath,
                      })
                    }
                  : undefined
              }
              style={{
                fontSize: 13.5,
                fontWeight: '600',
                color: c.accent,
                backgroundColor: mentionBg,
              }}
            >
              {` ${seg.display} `}
            </Txt>
          )
        }
        return (
          <Txt
            key={idx}
            kind="mono"
            style={{
              fontSize: 13.5,
              fontWeight: '600',
              color: seg.kind === 'skill' ? c.accent : c.text,
              backgroundColor: seg.kind === 'skill' ? mentionBg : cmdBg,
            }}
          >
            {` ${seg.text} `}
          </Txt>
        )
      })}
    </Txt>
  )
})

const InlineStopButton = memo(function InlineStopButton({
  canStop,
  stopping,
  busy,
  submitting,
  onStop,
}: {
  canStop: boolean
  stopping: boolean
  busy: boolean
  submitting: boolean
  onStop: () => void
}) {
  const { c, t, reduceMotion } = useKit()
  const stopSpring = useScalePress(reduceMotion, 0.96)
  const stopPress = usePress(onStop)
  const disabled = !canStop || submitting
  return (
    <Animated.View style={{ transform: [{ scale: stopSpring.scale }], flexShrink: 0 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={stopping ? t('正在请求停止', 'Stopping') : t('停止本轮', 'Stop turn')}
        accessibilityState={{ busy, disabled }}
        hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
        disabled={disabled}
        {...stopPress}
        onPressIn={() => {
          stopPress.onPressIn?.()
          if (!disabled) stopSpring.onPressIn()
        }}
        onPressOut={stopSpring.onPressOut}
        style={({ pressed }) => [
          styles.row,
          {
            gap: 5,
            minHeight: touch - 8,
            paddingHorizontal: 10,
            borderRadius: corners.pill,
            borderCurve: 'continuous',
            backgroundColor: c.dangerSoft,
            opacity: pressed ? 0.76 : 1,
          },
        ]}
      >
        {stopping ? (
          <DelayedSpinner size="small" color={c.danger} />
        ) : (
          <Square size={10} strokeWidth={2.3} color={c.danger} fill={c.danger} />
        )}
        <Txt kind="meta" style={{ fontWeight: '600', color: c.danger }}>
          {stopping ? t('停止中', 'Stopping') : t('停止', 'Stop')}
        </Txt>
      </Pressable>
    </Animated.View>
  )
})

function sameTurnActivity(a: TurnActivity | undefined, b: TurnActivity): boolean {
  return (
    a !== undefined &&
    a.phase === b.phase &&
    a.label === b.label &&
    a.detail === b.detail &&
    a.retryAtMs === b.retryAtMs &&
    a.needsHeaderIndicator === b.needsHeaderIndicator
  )
}

function useTurnControls(
  h: Host,
  id: string,
  runId: string | undefined,
  messages: Message[],
  pending: Pending[],
  statusNote: string | undefined,
  retryStatus: Host['chats'][string]['retryStatus'],
  compacting: boolean | undefined,
  cliConnectingAgent: string | undefined,
) {
  const { t, notice, feedback } = useKit()
  const { busy, run } = useAction()
  const [stopped, mark] = useState<string>()
  const stopping = busy || stopped === runId
  const canStop = Boolean(runId && h.canStop && h.writable && h.status === 'online' && !stopping)
  const requestStop = useCallback((onFailure?: () => void) => {
    if (!runId || !canStop) return
    feedback('select')
    mark(runId)
    void run(
      async () => {
        const warning = await mobile.stopRun(h.key, id, runId).catch((error) => {
          const latest = routesOf(mobile.snapshot()).find((host) => host.key === h.key)
          if (latest?.chats[id]?.runId === runId) onFailure?.()
          throw error
        })
        if (warning)
          notice(
            t(
              '已停止，请在电脑上核对停止标记和目标状态。',
              'Stopped. Check the stop marker and goal on your computer.',
            ),
          )
      },
      (msg) => {
        const latestChat = routesOf(mobile.snapshot()).find((x) => x.key === h.key)?.chats[id]
        // If the turn finished naturally while stop was in flight, stay silent instead of erroring.
        if (!latestChat?.runId || latestChat.runId !== runId) return
        mark(undefined)
        notice(msg)
      },
    )
  }, [runId, canStop, feedback, run, h.key, id, notice, t])
  const triggerStop = useCallback(() => requestStop(), [requestStop])

  const prevActivityRef = useRef<TurnActivity | undefined>(undefined)
  const activity = useMemo(() => {
    const next = deriveTurnActivity({
      runId,
      messages,
      pending,
      stopping,
      statusNote,
      retryStatus,
      compacting,
      cliConnectingAgent,
      t,
    })
    if (sameTurnActivity(prevActivityRef.current, next)) {
      return prevActivityRef.current!
    }
    prevActivityRef.current = next
    return next
  }, [runId, messages, pending, stopping, statusNote, retryStatus, compacting, cliConnectingAgent, t])

  const showStop = Boolean(runId && h.canStop && h.writable)
  const stop = useCallback(
    (submitting = false) => (
      <InlineStopButton
        canStop={canStop}
        stopping={stopping}
        busy={busy}
        submitting={submitting}
        onStop={triggerStop}
      />
    ),
    [canStop, stopping, busy, triggerStop],
  )

  return useMemo(
    () =>
      runId
        ? {
            activity,
            stopping,
            canStop,
            triggerStop,
            requestStop,
            stop: showStop ? stop : undefined,
          }
        : { activity },
    [runId, activity, stopping, canStop, triggerStop, requestStop, showStop, stop],
  )
}

const Delegation = memo(function Delegation({
  hostKey,
  hostLabel,
  online,
  writable,
  hasActiveRun = false,
  id,
  agent: x,
  inline = false,
}: {
  hostKey: string
  hostLabel: string
  online: boolean
  writable: boolean
  hasActiveRun?: boolean
  id: string
  agent: Subagent
  inline?: boolean
}) {
  const { open } = useFlow()
  const { c, dark, t, zh, feedback, reduceMotion } = useKit()
  const ask = usePrompt()
  const { busy, run } = useAction()
  const [expanded, setExpanded] = useState(false)
  const task = x.currentTaskId
  const normalizedStatus = normalizeSubagentStatus(x.status)
  const isActive = isDelegationLive(x, online, hasActiveRun)
  const showWaiting = isActive && Boolean(x.waitingForInput)
  const isOfflineStale =
    !online && (normalizedStatus === 'running' || Boolean(x.waitingForInput) || Boolean(x.cancellable))
  const effectiveStatus: SubagentTaskStatus = isActive
    ? 'running'
    : normalizedStatus === 'running'
      ? 'unknown'
      : normalizedStatus
  const st = subagentStatusVisual(effectiveStatus, c, dark, showWaiting)
  const liveElapsed = useElapsed(x.startedAt ?? x.createdAt, isActive)
  const settledDuration =
    !isActive && x.startedAt && x.finishedAt && x.finishedAt >= x.startedAt
      ? formatDurationMs(x.finishedAt - x.startedAt)
      : undefined
  const durationLabel = isActive ? liveElapsed : settledDuration

  const fullSummary = x.result || x.activity || ''
  const hasError = Boolean(x.error)
  const previewSource = x.error || x.result || x.activity
  const previewText = useMemo(
    () => (previewSource ? stripPreviewMarkdown(previewSource) : ''),
    [previewSource],
  )
  const metaLine = join(formatAgentName(x.runtime), shortModelLabel(x.model))
  const canOpenThread = Boolean(x.threadId && x.threadId !== id)
  const canExpand = Boolean(previewText || hasError)
  const canCancel = Boolean(stage >= 2 && online && writable && x.cancellable && task)
  const copyPayload = x.result || x.error || x.activity || ''
  const directJumpForInput = showWaiting && canOpenThread

  const statusLabel = showWaiting
    ? t('需要回答', 'Needs input')
    : isOfflineStale
      ? t('离线暂存', 'Offline')
      : isActive && x.status === 'queued'
        ? t('排队中', 'Queued')
        : formatSubagentStatus(effectiveStatus, zh)

  const chevronStyle = useRotation(expanded, reduceMotion, '0deg', '90deg')
  const springPress = useScalePress(reduceMotion, 0.985)

  const openChildThread = useCallback(() => {
    if (!x.threadId || x.threadId === id) return
    feedback('select')
    open({ name: 'chat', hostId: hostKey, conversationId: x.threadId })
  }, [x.threadId, id, feedback, open, hostKey])

  const handleHeaderPress = useCallback(() => {
    if (directJumpForInput) {
      openChildThread()
    } else if (canExpand) {
      feedback('select')
      setExpanded((v) => !v)
    } else if (canOpenThread) {
      openChildThread()
    }
  }, [directJumpForInput, canExpand, canOpenThread, feedback, openChildThread])

  const headerInteractive = canExpand || canOpenThread
  const headerPress = usePress(handleHeaderPress)

  const confirm = useCallback(() => {
    if (!task) return
    feedback('select')
    ask(
      t('取消这次委派？', 'Cancel delegation?'),
      join(hostLabel, x.name) +
        '\n' +
        t(
          '将取消这次委派和它的子任务。其他电脑上的协作仍可能继续。',
          'This cancels the delegation and its subtasks. Collaboration on other computers may continue.',
        ),
      [
        { text: t('返回', 'Back'), style: 'cancel' },
        {
          text: t('取消委派', 'Cancel delegation'),
          style: 'destructive',
          onPress: () => run(() => mobile.cancelDelegation(hostKey, id, task)),
        },
      ],
    )
  }, [task, feedback, t, hostLabel, x.name, run, hostKey, id])

  return (
    <Animated.View
      style={[
        inline ? { marginTop: 2 } : { marginHorizontal: 16, marginTop: 8 },
        { transform: [{ scale: springPress.scale }] },
      ]}
    >
      <View
        style={[
          subagentCardStyles.card,
          {
            backgroundColor: c.card,
            borderColor: showWaiting ? c.warning : st.isFailed ? c.dangerSoft : c.border,
          },
        ]}
      >
        <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
          <Pressable
            accessibilityRole={headerInteractive ? 'button' : 'text'}
            accessibilityState={!directJumpForInput && canExpand ? { expanded } : undefined}
            disabled={!headerInteractive}
            {...(headerInteractive ? headerPress : {})}
            onPressIn={
              headerInteractive
                ? () => {
                    headerPress.onPressIn?.()
                    springPress.onPressIn()
                  }
                : undefined
            }
            onPressOut={headerInteractive ? springPress.onPressOut : undefined}
            style={({ pressed }) => [
              subagentCardStyles.header,
              { flex: 1, minWidth: 0, paddingRight: canCancel ? 6 : 12 },
              pressed && headerInteractive ? { backgroundColor: c.surface } : undefined,
            ]}
          >
            <View style={[subagentCardStyles.iconBox, { backgroundColor: st.iconBg }]}>
              {st.isLive ? (
                <ThinkingOrb size={13} color={st.color} />
              ) : (
                <View style={[subagentCardStyles.statusDot, { backgroundColor: st.color }]} />
              )}
            </View>
            <View style={subagentCardStyles.headerMain}>
              <View style={subagentCardStyles.titleRow}>
                <Txt kind="label" numberOfLines={1} ellipsizeMode="tail" style={[subagentCardStyles.title, { color: c.text }]}>
                  {x.name}
                </Txt>
                <View style={[subagentCardStyles.badge, { backgroundColor: st.badgeBg }]}>
                  <Txt kind="meta" numberOfLines={1} style={[subagentCardStyles.badgeText, { color: st.color }]}>
                    {statusLabel}
                  </Txt>
                </View>
              </View>
              {!!metaLine && (
                <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ fontSize: 11.5, lineHeight: 15, color: c.muted }}>
                  {metaLine}
                </Txt>
              )}
              {!expanded && !!previewText && (
                <Txt
                  kind="meta"
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  style={[subagentCardStyles.preview, { color: hasError && !x.result ? c.danger : c.secondary }]}
                >
                  {previewText}
                </Txt>
              )}
            </View>
            <View style={subagentCardStyles.trailing}>
              {!!durationLabel && !directJumpForInput && (
                <Txt kind="meta" style={[subagentCardStyles.duration, { color: c.muted }]}>
                  {durationLabel}
                </Txt>
              )}
              {directJumpForInput ? (
                <View style={[subagentCardStyles.openThreadPill, { backgroundColor: st.badgeBg }]}>
                  <Txt kind="meta" style={{ fontSize: 11.5, fontWeight: '600', color: st.color }}>
                    {t('前往回答', 'Reply')}
                  </Txt>
                  <ArrowUpRight size={12} strokeWidth={2} color={st.color} />
                </View>
              ) : canExpand ? (
                <Animated.View style={chevronStyle}>
                  <ChevronRight size={14} strokeWidth={2} color={c.muted} />
                </Animated.View>
              ) : canOpenThread ? (
                <ChevronRight size={14} strokeWidth={2} color={c.muted} />
              ) : null}
            </View>
          </Pressable>
          {canCancel && (
            <View style={{ paddingTop: 10, paddingRight: 10, flexShrink: 0 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('取消委派', 'Cancel delegation')}
                accessibilityState={{ busy }}
                disabled={busy}
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                onPress={confirm}
                style={({ pressed }) => [
                  subagentCardStyles.cancelPill,
                  {
                    backgroundColor: c.dangerSoft,
                    opacity: busy ? 0.5 : pressed ? 0.72 : 1,
                  },
                ]}
              >
                {busy ? (
                  <DelayedSpinner size="small" color={c.danger} />
                ) : (
                  <Square size={9} strokeWidth={2.2} color={c.danger} fill={c.danger} />
                )}
                <Txt kind="meta" style={{ fontSize: 11.5, fontWeight: '600', color: c.danger }}>
                  {t('取消', 'Cancel')}
                </Txt>
              </Pressable>
            </View>
          )}
        </View>
        {expanded && canExpand && (
          <RevealMotion animate reduce={reduceMotion} offset={-4} duration={150}>
            <View style={[subagentCardStyles.divider, { backgroundColor: c.border }]} />
            <View style={subagentCardStyles.body}>
              {hasError && x.error && (
                <View style={[subagentCardStyles.errorBox, { backgroundColor: c.dangerSoft }]}>
                  <Txt selectable style={{ fontSize: 13, lineHeight: 19, color: c.danger }}>
                    {x.error}
                  </Txt>
                </View>
              )}
              {!!fullSummary && fullSummary !== x.error && (
                <Reply body={fullSummary} streaming={false} />
              )}
              {(canOpenThread || !!copyPayload) && (
                <View style={subagentCardStyles.footer}>
                  {canOpenThread ? (
                    <Pressable
                      accessibilityRole="button"
                      hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                      onPress={openChildThread}
                      style={({ pressed }) => [
                        subagentCardStyles.openThreadPill,
                        { backgroundColor: pressed ? c.softDeep : c.soft },
                      ]}
                    >
                      <Txt kind="meta" style={{ fontSize: 12, fontWeight: '600', color: c.accent }}>
                        {t('查看子对话', 'Open thread')}
                      </Txt>
                      <ArrowUpRight size={12.5} strokeWidth={2} color={c.accent} />
                    </Pressable>
                  ) : (
                    <View />
                  )}
                  {!!copyPayload && (
                    <CopyFeedbackButton text={copyPayload} label={t('复制内容', 'Copy summary')} />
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

const DelegationGroup = memo(function DelegationGroup({
  hostKey,
  hostLabel,
  online,
  writable,
  hasActiveRun = false,
  id,
  agents,
  inline = false,
}: {
  hostKey: string
  hostLabel: string
  online: boolean
  writable: boolean
  hasActiveRun?: boolean
  id: string
  agents: readonly Subagent[]
  inline?: boolean
}) {
  const { c, dark, t, zh, feedback, reduceMotion } = useKit()
  const summary = useMemo(
    () => summarizeDelegations(agents, online, hasActiveRun),
    [agents, online, hasActiveRun],
  )
  const [expanded, setExpanded] = useState(() => summary.waiting > 0)
  const chevronStyle = useRotation(expanded, reduceMotion, '0deg', '90deg')
  const springPress = useScalePress(reduceMotion, 0.985)
  const toggle = useCallback(() => {
    feedback('select')
    setExpanded((v) => !v)
  }, [feedback])
  const press = usePress(toggle)

  useEffect(() => {
    if (summary.waiting > 0) setExpanded(true)
  }, [summary.waiting])

  if (agents.length === 0) return null
  if (agents.length === 1) {
    const only = agents[0]!
    return (
      <Delegation
        hostKey={hostKey}
        hostLabel={hostLabel}
        online={online}
        writable={writable}
        hasActiveRun={hasActiveRun}
        id={id}
        agent={only}
        inline={inline}
      />
    )
  }

  const groupStatus: SubagentTaskStatus =
    summary.running > 0 || summary.waiting > 0
      ? 'running'
      : summary.failed > 0
        ? 'failed'
        : summary.completed > 0
          ? 'completed'
          : summary.cancelled > 0
            ? 'cancelled'
            : 'unknown'
  const st = subagentStatusVisual(groupStatus, c, dark, summary.waiting > 0)
  const countsLine = formatDelegationSummaryCounts(summary, zh)

  return (
    <View style={inline ? { marginTop: 2 } : { marginHorizontal: 16, marginTop: 8 }}>
      <Animated.View style={{ transform: [{ scale: springPress.scale }] }}>
        <View
          style={[
            subagentCardStyles.card,
            {
              backgroundColor: c.card,
              borderColor: summary.waiting > 0 ? c.warning : st.isFailed ? c.dangerSoft : c.border,
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            {...press}
            onPressIn={() => {
              press.onPressIn?.()
              springPress.onPressIn()
            }}
            onPressOut={springPress.onPressOut}
            style={({ pressed }) => [
              subagentCardStyles.header,
              { alignItems: 'center' },
              pressed ? { backgroundColor: c.surface } : undefined,
            ]}
          >
            <View style={[subagentCardStyles.iconBox, { backgroundColor: st.iconBg, marginTop: 0 }]}>
              {st.isLive ? (
                <ThinkingOrb size={13} color={st.color} />
              ) : (
                <Users size={13.5} strokeWidth={1.85} color={st.color} />
              )}
            </View>
            <View style={subagentCardStyles.headerMain}>
              <Txt
                kind="label"
                numberOfLines={1}
                ellipsizeMode="tail"
                style={[subagentCardStyles.title, { color: summary.waiting > 0 ? c.warning : c.text }]}
              >
                {countsLine
                  ? t(`子代理 ${summary.total} · ${countsLine}`, `Subagents ${summary.total} · ${countsLine}`)
                  : t(`子代理 · ${summary.total}`, `Subagents · ${summary.total}`)}
              </Txt>
            </View>
            <View style={[subagentCardStyles.trailing, { paddingTop: 0 }]}>
              <Animated.View style={chevronStyle}>
                <ChevronRight size={14} strokeWidth={2} color={c.muted} />
              </Animated.View>
            </View>
          </Pressable>
          {expanded && (
            <RevealMotion animate reduce={reduceMotion} offset={-4} duration={140}>
              <View style={[subagentCardStyles.divider, { backgroundColor: c.border }]} />
              <View style={{ paddingHorizontal: 8, paddingTop: 6, paddingBottom: 8, gap: 6 }}>
                {agents.map((x) => (
                  <Delegation
                    key={`${x.id}:${x.currentTaskId ?? ''}`}
                    hostKey={hostKey}
                    hostLabel={hostLabel}
                    online={online}
                    writable={writable}
                    hasActiveRun={hasActiveRun}
                    id={id}
                    agent={x}
                    inline
                  />
                ))}
              </View>
            </RevealMotion>
          )}
        </View>
      </Animated.View>
    </View>
  )
})

function RequestNotice({ h, page, answered }: { h: Host; page: ChatPage; answered?: string }) {
  const { t, c } = useKit()
  const { replace } = useFlow()
  return (
    <View style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 8 }}>
      <Txt style={{ color: c.muted }}>
        {answered && answered === page.interactionId
          ? t('已提交回答，请查看电脑返回的结果。', 'Answer submitted. Check the computer’s response.')
          : h.status !== 'online'
            ? t('连接后核对原问题', 'Reconnect to verify this request')
            : !h.inboxReady
              ? t('正在核对原问题', 'Checking the original request')
              : page.interactionId
                ? t('原请求已处理或不再有效', 'The original request was handled or has expired.')
                : t(
                    '此提醒缺少原问题编号，请核对当前话题。',
                    'This notification does not identify the question. Review the conversation.',
                  )}
      </Txt>
      {(!answered || h.pending.some((p) => p.conversationId === page.conversationId)) && (
        <Button
          label={t('查看当前话题', 'View current conversation')}
          variant="plain"
          onPress={() => replace({ name: 'chat', hostId: h.key, conversationId: page.conversationId })}
        />
      )}
    </View>
  )
}

function sameRefArray<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function stabilizeDeliveryIssues(
  prev: ReadonlyMap<string, MessageDeliveryIssue>,
  next: ReadonlyMap<string, MessageDeliveryIssue>,
): ReadonlyMap<string, MessageDeliveryIssue> {
  if (prev === next) return prev
  if (prev.size === 0 && next.size === 0) return prev
  let sameMap = prev.size === next.size
  let rebuilt: Map<string, MessageDeliveryIssue> | undefined
  for (const [k, v] of next) {
    const old = prev.get(k)
    if (old && old.kind === v.kind && old.delivery === v.delivery) {
      if (rebuilt) rebuilt.set(k, old)
    } else {
      sameMap = false
      if (!rebuilt) {
        rebuilt = new Map()
        for (const [pk, pv] of next) {
          if (pk === k) break
          const prevHit = prev.get(pk)
          rebuilt.set(pk, prevHit && prevHit.kind === pv.kind && prevHit.delivery === pv.delivery ? prevHit : pv)
        }
      }
      rebuilt.set(k, v)
    }
  }
  if (sameMap) return prev
  return rebuilt ?? next
}

function stabilizeSubagentPlacement(
  prev: {
    byMessageId: ReadonlyMap<string, readonly Subagent[]>
    headerSubagents: readonly Subagent[]
  },
  next: {
    byMessageId: ReadonlyMap<string, readonly Subagent[]>
    headerSubagents: readonly Subagent[]
  },
) {
  const headerSubagents = sameRefArray(prev.headerSubagents, next.headerSubagents)
    ? prev.headerSubagents
    : next.headerSubagents
  let byMessageId = next.byMessageId
  if (prev.byMessageId.size === 0 && next.byMessageId.size === 0) {
    byMessageId = prev.byMessageId
  } else {
    let sameMap = prev.byMessageId.size === next.byMessageId.size
    const reconciled = new Map<string, readonly Subagent[]>()
    for (const [k, list] of next.byMessageId) {
      const oldList = prev.byMessageId.get(k)
      if (oldList && sameRefArray(oldList, list)) {
        reconciled.set(k, oldList)
      } else {
        sameMap = false
        reconciled.set(k, list)
      }
    }
    byMessageId = sameMap ? prev.byMessageId : reconciled
  }
  if (byMessageId === prev.byMessageId && headerSubagents === prev.headerSubagents) {
    return prev
  }
  return { byMessageId, headerSubagents }
}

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
            borderRadius: corners.pill,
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

const MissedAnchorBanner = memo(function MissedAnchorBanner({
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
  const { t } = useKit()
  const added = mark ? messages.findIndex((m) => m.id === mark.id) : 0
  const grew = Boolean(mark && added === 0 && (messages[0]?.content.length ?? 0) > mark.size)
  const hasUnread = added > 0 || grew || hasActiveRun
  const jumpLabel = join(
    t('回到最新', 'Jump to latest'),
    added > 0 ? t(added + ' 条新消息', added + ' new') : grew && t('有新内容', 'Updated'),
  )

  return (
    <JumpToLatest
      visible={Boolean(mark && !answeringInput)}
      hasUnread={hasUnread}
      jumpLabel={jumpLabel}
      onJumpLatest={onJumpLatest}
      onHidden={mark ? undefined : onHidden}
    />
  )
})

const JumpToLatestOverlay = memo(function JumpToLatestOverlay({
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

const ChatEmptyCanvas = memo(function ChatEmptyCanvas({
  bot,
  tintHalo,
  title,
  projectName,
  seed,
  suggestions,
  botSubtitle,

  archived,
  extraPad,

  onSelectPrompt,
}: {
  bot?: Bot
  tintHalo?: string
  title: string
  projectName?: string
  seed?: ProjectSeed
  suggestions?: StarterSeed
  botSubtitle?: string

  archived: boolean
  extraPad: number

  onSelectPrompt: (prompt: string) => void
}) {
  const { c, dark } = useKit()
  const starters = useStarterPrompts(suggestions)
  const haloBorder = dark ? 'rgba(255,255,255,0.08)' : 'rgba(28,28,30,0.06)'
  const { fontScale } = useWindowDimensions()
  const [pane, measure] = useState<{ width: number; height: number }>()
  const { compact, columns, greeting } = projectWelcome(pane, fontScale)
  const hasCard = !archived && !!(seed || starters?.length)
  const split = hasCard && columns
  const inline = compact && (!split || greeting === 'inline')
  const portrait = inline ? 36 : 52
  const showAvatar = !hasCard || greeting !== 'hidden'
  const identity = (
    <View style={{ width: split ? '40%' : '100%', alignItems: 'center', gap: inline ? 5 : 12 }}>
      {bot ? (
        showAvatar && (
          <View
            style={[
              styles.centered,
              {
                width: portrait + (inline ? 8 : 16),
                height: portrait + (inline ? 8 : 16),
                borderRadius: inline ? corners.card : corners.dialog,
                borderCurve: 'continuous',
                backgroundColor: tintHalo ?? c.surface,
                borderWidth: StyleSheet.hairlineWidth,
                borderColor: haloBorder,
              },
            ]}
          >
            <LivingBot size={portrait}><BotFace bot={bot} size={portrait} /></LivingBot>
          </View>
        )
      ) : showAvatar ? (
        <ChatGreeting inline={inline} />
      ) : null}
      {bot ? (
        <View style={{ alignItems: 'center', gap: 4, maxWidth: 320 }}>
          <Txt kind="title" numberOfLines={2} style={{ fontSize: inline ? 17 : 19, lineHeight: inline ? 22 : 25, textAlign: 'center' }}>
            {title}
          </Txt>
          {!!botSubtitle && showAvatar && (
            <Txt kind="meta" numberOfLines={1} style={{ textAlign: 'center' }}>
              {botSubtitle}
            </Txt>
          )}
        </View>
      ) : projectName ? (
        <View style={[styles.row, { gap: 6, maxWidth: '92%' }]}>
          <Folder size={15} color={c.secondary} />
          <Txt kind="meta" numberOfLines={1} ellipsizeMode="middle" style={{ flexShrink: 1 }}>
            {projectName}
          </Txt>
        </View>
      ) : null}
    </View>
  )

  return (
    <ScrollView
      style={StyleSheet.absoluteFill}
      onLayout={({ nativeEvent: { layout: { width, height } } }) =>
        measure((old) => old?.width === width && old.height === height ? old : { width, height })}
      contentContainerStyle={{
        flexGrow: 1,
        justifyContent: 'center',
        alignItems: 'center',
        paddingHorizontal: (compact ? 14 : 20) + extraPad,
        paddingTop: compact ? 6 : 20,
        paddingBottom: compact ? 14 : 34,
      }}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
    >
      <View style={{
        width: '100%', maxWidth: split ? 820 : 445, alignItems: 'center',
        flexDirection: split ? 'row' : 'column', gap: split ? 16 : compact ? 6 : 12,
      }}>
        {(showAvatar || bot || projectName) && identity}
        {hasCard && (
          <View style={split ? { flex: 1, minWidth: 0 } : { width: '100%' }}>
            <ProjectSuggestions seed={seed} fill={onSelectPrompt} compact={compact}>
              {starters && <StarterList prompts={starters} fill={onSelectPrompt} compact={compact} />}
            </ProjectSuggestions>
          </View>
        )}
      </View>
    </ScrollView>
  )
})

export function Conversation({ host: h, page }: { host: Host; page: ChatPage }) {
  const { t, c, zh, dark, feedback, reduceMotion, notice } = useKit()
  const { hosts } = useDirectory()
  const flow = useFlow()
  const { height, fontScale } = useWindowDimensions()
  const { detailWidth } = useLayoutMetrics()
  const inlineFiles = stage >= 2 && detailWidth >= 358 + Math.max(0, fontScale - 1) * 116
  const extraPad = detailWidth > READING_MAX_WIDTH + 40 ? Math.floor((detailWidth - (READING_MAX_WIDTH + 40)) / 2) : 0
  const wideBubble = detailWidth > 620
  const [viewport, resize] = useState(height)
  const viewportRef = useRef(viewport)
  viewportRef.current = viewport
  const [controlHeight, measureControls] = useState(0)
  const [answered, acknowledge] = useState<string>()
  const [folded, remember] = useState<string>()
  const [recording, setRecording] = useState(false)
  const [composerPopover, setComposerPopover] = useState<ReactNode>(null)
  const [previewFile, setPreviewFile] = useState<FileLink | null>(null)
  const [memoryAttachment, setMemoryAttachment] = useState<{ name: string; content: string } | null>(null)
  const {
    target: runtimeTarget,
    visible: runtimeOpen,
    open: pickRuntime,
    models: openRuntimePicker,
    close: closeRuntime,
  } = useComputerRuntime()
  const [renameOpen, setRenameOpen] = useState(false)
  const [goalSetupOpen, setGoalSetupOpen] = useState(false)
  const [subagentHubOpen, setSubagentHubOpen] = useState(false)
  const [subagentHubInitialId, setSubagentHubInitialId] = useState<string | null>(null)
  const [nativeRoster, setNativeRoster] = useState<NativeSubagentEntry[]>([])
  const [queueSheetOpen, setQueueSheetOpen] = useState(false)
  const [actionMessage, setActionMessage] = useState<Message | null>(null)
  const [selectMessage, setSelectMessage] = useState<Message | null>(null)
  const [interruptingQueue, setInterruptingQueue] = useState(false)
  const id = page.conversationId
  const rawChat = h.chats[id]
  const chat = useOptimisticChatRuntime(h, id, rawChat)
  const composerHost = useMemo(
    () => (chat && chat !== rawChat ? { ...h, chats: { ...h.chats, [id]: chat } } : h),
    [h, id, chat, rawChat],
  )
  const thread = useMemo(() => h.threads.find((x) => x.id === id), [h.threads, id])
  const bot = useMemo(
    () => resolveConversationBot(h.bots, id, chat?.botId, thread?.botId),
    [h.bots, id, chat?.botId, thread?.botId],
  )
  const botId = bot?.id || chat?.botId || thread?.botId
  const tint = useMemo(
    () => (bot ? botTint(resolveBotColor(bot, routesOf(mobile.snapshot())), bot.avatar || bot.id, dark) : undefined),
    [bot, dark],
  )
  const anchor = page.messageId
  const [error, fail] = useState('')
  const [olderError, setOlderError] = useState('')
  const [loading, load] = useState(true)
  const [menu, show] = useState(false)
  const readSeq = useRef(0)
  const contentHeightRef = useRef(0)
  const older = useAction()
  const scope = useMemo(() => JSON.stringify([h.key, h.environmentId, id]), [h.key, h.environmentId, id])
  const outboxKey = useMemo(() => localOutboxScope(h.key, h.environmentId, id), [h.key, h.environmentId, id])
  const localSends = useSyncExternalStore(
    subscribeLocalOutbox,
    useCallback(() => getLocalOutbox(outboxKey), [outboxKey]),
  )
  // Memoize & stabilize delivery issues ONLY on `[h.deliveries, id]` so 30fps `chat?.messages` token deltas
  // and unrelated delivery churn never recreate `renderItem` (`item`) or re-render settled `<MessageRow>` cells.
  const prevDeliveryIssuesRef = useRef<ReadonlyMap<string, MessageDeliveryIssue>>(new Map())
  const deliveryIssuesByMessageId = useMemo(() => {
    const next = stabilizeDeliveryIssues(prevDeliveryIssuesRef.current, extractDeliveryIssues(h.deliveries, id))
    prevDeliveryIssuesRef.current = next
    return next
  }, [h.deliveries, id])
  const chatLoaded = Boolean(chat)
  const hasMore = Boolean(chat?.hasMore)
  const timelineProjection = useMemo(
    () =>
      projectOptimisticTimeline({
        serverMessages: chat?.messages,
        deliveries: h.deliveries,
        localSends,
        conversationId: id,
        chatLoaded,
        hasMore,
      }),
    [chat?.messages, h.deliveries, localSends, id, chatLoaded, hasMore],
  )
  const messages = timelineProjection.invertedMessages
  const prevSubagentsRef = useRef<{
    byMessageId: ReadonlyMap<string, readonly Subagent[]>
    headerSubagents: readonly Subagent[]
  }>({ byMessageId: new Map(), headerSubagents: [] })
  const subagentPlacement = useMemo(() => {
    const raw = partitionTimelineSubagents({
      subagents: chat?.subagents,
      invertedMessages: messages,
      activeRunId: chat?.runId,
      online: h.status === 'online',
    })
    const stable = stabilizeSubagentPlacement(prevSubagentsRef.current, raw)
    prevSubagentsRef.current = stable
    return stable
  }, [chat?.subagents, messages, chat?.runId, h.status])
  const delegationIndex = useMemo(
    () => buildDelegationTaskIndex(chat?.subagents),
    [chat?.subagents],
  )
  const knownIdsRef = useRef<{ scope: string; seeded: boolean; ids: Set<string>; live: Map<string, number> }>({
    scope,
    seeded: false,
    ids: new Set(),
    live: new Map(),
  })
  if (knownIdsRef.current.scope !== scope) {
    knownIdsRef.current = { scope, seeded: false, ids: new Set(), live: new Map() }
  }
  useEffect(() => {
    setOlderError('')
    contentHeightRef.current = 0
    setInterruptingQueue(false)
    setQueueSheetOpen(false)
    setActionMessage(null)
    setSelectMessage(null)
    setNativeRoster([])
    setSubagentHubInitialId(null)
  }, [scope])
  // Seed initial loaded or cached messages so cold-open never plays entry motion,
  // while newly sent user turns and newly arrived live replies animate once only
  // (TTL prevents FlatList cell recycling from replaying entrance motion later).
  const nowMs = Date.now()
  if (!knownIdsRef.current.seeded && (!!chat || !loading)) {
    knownIdsRef.current.seeded = true
    for (const m of messages) knownIdsRef.current.ids.add(m.id)
  } else if (knownIdsRef.current.seeded) {
    for (const [liveId, ts] of knownIdsRef.current.live) {
      if (nowMs - ts > 2500) knownIdsRef.current.live.delete(liveId)
    }
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i]!
      if (!knownIdsRef.current.ids.has(m.id)) {
        knownIdsRef.current.ids.add(m.id)
        if (i <= 1) knownIdsRef.current.live.set(m.id, nowMs)
      }
    }
  }
  const loadOlder = useCallback(() => {
    if (!chat?.hasMore || older.busy || h.status !== 'online') return
    setOlderError('')
    void older.run(
      () => mobile.older(h.key, id),
      (msg) => setOlderError(msg),
    )
  }, [chat?.hasMore, older, h.status, h.key, id])
  const focused = useIsFocused()
  const finished = useMemo(
    () => messages.find((m) => m.role === 'assistant' && !m.streaming && !isSystemOrSubagentNotice(m))?.id,
    [messages],
  )
  const lastReply = useRef<{ id?: string } | undefined>(undefined)
  useEffect(() => {
    if (!focused || loading) {
      lastReply.current = undefined
      return
    }
    if (finished && lastReply.current && lastReply.current.id !== finished && messages[0]?.id === finished) {
      AccessibilityInfo.announceForAccessibility(t('收到新回复', 'New response received'))
    }
    lastReply.current = { id: finished }
  }, [focused, loading, finished, t])
  const pending = useMemo(() => h.pending.filter((p) => p.conversationId === id), [h.pending, id])
  const relevant = useMemo(() => relevantQuestions(pending, page), [pending, page])
  const hasRelevant = relevant.length > 0
  const hasRelevantRef = useRef(hasRelevant)
  hasRelevantRef.current = hasRelevant
  const requestVisible = !!page.interactionId && hasRelevant
  const keys = useMemo(() => relevant.map((p) => requestKey(h, p)), [h.key, h.environmentId, relevant])
  const forms = useMemo(() => relevant.map((p, i) => formKey(keys[i], p)), [keys, relevant])
  const timeline = useTimeline(
    messages,
    scope,
    requestVisible ? undefined : anchor,
    !anchor && !page.fromEvent && !page.notificationId && !page.interactionId && !pending.length,
    loading,
  )
  const { ref, mark, missed, highlight, exists, resumeId } = timeline
  // Only subscribe Conversation itself to keyboard state when an interactive Question card needs it.
  // Jump-to-latest manages its own keyboard subscription so tapping the composer never re-renders Conversation!
  const keyboard = useKeyboardOpen(hasRelevant)
  const hasDraft = useCallback(() => !!h.uploads[id]?.length || !!draftText(h, id), [h, id])
  const seen = useRef(keys)
  const [activeRequest, activate] = useState<string | undefined>(() =>
    requestVisible || (!hasDraft() && !keyboard) ? keys[0] : undefined,
  )
  useEffect(() => {
    const arrived = keys.find((key) => !seen.current.includes(key))
    seen.current = keys
    if (activeRequest && keys.includes(activeRequest)) return
    const composing = hasDraft() || !!TextInput.State.currentlyFocusedInput()
    if (arrived && !recording && (requestVisible || (!mark && !composing))) activate(arrived)
    else if (activeRequest) activate(undefined)
  }, [keys, activeRequest, requestVisible, hasDraft, recording, mark])
  function toggleRequest(key: string) {
    if (recording) {
      notice(
        t('请等待听写结束，或点方块取消听写。', 'Wait for dictation to finish or tap the square to cancel.'),
      )
      return
    }
    feedback('select')
    Keyboard.dismiss()
    remember(key)
    activate((current) => (key === current ? undefined : key))
  }
  const { expanded: answering, selected, next } = requestSelection(keys, activeRequest, folded)
  const activePending = useMemo(
    () => relevant.find((_, i) => keys[i] === activeRequest),
    [relevant, keys, activeRequest],
  )
  // T3 Prompt Contract: structured questions replace the composer when open;
  // approvals stay stacked directly above the composer so steering remains live.
  const answeringInput = answering && activePending?.kind === 'input'
  const approvalActive = answering && !!activePending && activePending.kind !== 'input'

  const openMenu = useCallback(() => {
    Keyboard.dismiss()
    show(true)
  }, [])
  const autoLoadRef = useRef({
    hasMore: false,
    busy: false,
    online: false,
    loadOlder,
  })
  autoLoadRef.current = {
    hasMore: !!chat?.hasMore,
    busy: older.busy || loading || !!olderError,
    online: h.status === 'online',
    loadOlder,
  }
  const checkAutoLoadOlder = useCallback(
    (offset: number, contentHeight: number, viewportHeight: number) => {
      const s = autoLoadRef.current
      if (
        shouldLoadOlderHistory({
          offset,
          contentHeight: contentHeight || contentHeightRef.current,
          viewportHeight,
          hasMore: s.hasMore,
          loading: s.busy,
          online: s.online,
        })
      ) {
        s.loadOlder()
      }
    },
    [],
  )
  const turn = useTurnControls(
    h,
    id,
    chat?.runId,
    messages,
    pending,
    chat?.statusNote,
    chat?.retryStatus,
    chat?.compacting,
    chat?.cliConnectingAgent,
  )
  const turnRef = useRef(turn)
  turnRef.current = turn
  const read = useCallback(async () => {
    const seq = ++readSeq.current
    fail('')
    load(true)
    try {
      const before = routesOf(mobile.snapshot()).find((x) => x.key === h.key)
      const reading = before?.pending.some((p) => p.conversationId === id) ? undefined : resumeId()
      await mobile.open(h.key, id, anchor || reading)
      if (seq !== readSeq.current) return
      const current = routesOf(mobile.snapshot()).find((x) => x.key === h.key)
      if (current?.writable) {
        const unreadMatches = current.notices.filter(
          (item) =>
            !item.read &&
            item.conversationId === id &&
            ((page.notificationId &&
              item.id === page.notificationId &&
              item.runId === page.runId &&
              item.interactionId === page.interactionId &&
              item.messageId === page.messageId) ||
              (!item.interactionId &&
                (item.kind === 'completed' || item.kind === 'failed' || item.kind === 'interrupted'))),
        )
        for (const item of unreadMatches) {
          void mobile.markRead(h.key, item.id).catch(() => {})
        }
      }
    } catch (e) {
      if (seq !== readSeq.current) return
      const hasCachedChat = Boolean(
        routesOf(mobile.snapshot()).find((x) => x.key === h.key)?.chats[id],
      )
      // When local chat history is already rendered, do not push a jarring retry bar onto the
      // top of the screen for transient reconnect/handoff blips (`Session` auto-resumes focus).
      if (!hasCachedChat || !isTransientSyncError(e)) {
        fail(problem(e, t))
      }
    } finally {
      if (seq === readSeq.current) load(false)
    }
  }, [id, h.key, anchor, page.notificationId, page.runId, page.interactionId, page.messageId, resumeId, t])
  useFocusEffect(
    useCallback(() => {
      mobile.setViewing?.(h.key, id)
      if (h.status === 'online') void read()
      else {
        fail('')
        load(false)
      }
      return () => {
        ++readSeq.current
        mobile.setViewing?.(h.key, null)
      }
    }, [read, h.key, h.status, id]),
  )
  const loadedScopeKey = `${h.key}:${id}`
  const hadLoadedRef = useRef<{ key: string; hadChat: boolean }>({ key: loadedScopeKey, hadChat: false })
  if (hadLoadedRef.current.key !== loadedScopeKey) {
    hadLoadedRef.current = { key: loadedScopeKey, hadChat: Boolean(rawChat) }
  } else if (rawChat && !hadLoadedRef.current.hadChat) {
    hadLoadedRef.current.hadChat = true
  }
  useEffect(() => {
    if (
      hadLoadedRef.current.key === loadedScopeKey &&
      hadLoadedRef.current.hadChat &&
      !rawChat &&
      !thread &&
      !bot &&
      h.status === 'online' &&
      h.directoryReady &&
      !loading
    ) {
      hadLoadedRef.current.hadChat = false
      notice(t('该对话已被删除。', 'This conversation was deleted.'))
      flow.back()
    }
  }, [loadedScopeKey, rawChat, thread, bot, h.status, h.directoryReady, loading, notice, t, flow])
  const title = bot?.name || chat?.title || thread?.title || t('对话', 'Conversation')
  const owner = bot ? chat?.title : thread && source(h, thread)
  const agent = formatAgentName(thread?.agent || chat?.agent)
  const runtimeLabel = shortModelLabel(chat?.model, bot ? formatAgentName(bot.agent) || agent : agent)
  const showSyncPill = useDelayedFlag(loading && !!chat, 160)
  const showConnectingPill = useDelayedFlag(h.status === 'connecting' && !!chat, 160)
  const showOfflinePill = useDelayedFlag(h.status === 'offline' && !!chat, 800)
  const showPausedPill = Boolean(!loading && !!error)
  const needsHostAction =
    h.status === 'login' || h.status === 'approval' || h.status === 'mismatch' || h.status === 'upgrade'
  const pill = useMemo(() => {
    if (showOfflinePill) {
      return {
        label: 'Offline',
        tone: 'warning' as const,
        actionLabel: 'Reconnect',
        onAction: () => {
          void mobile.refresh()
          void read()
        },
      }
    }
    if (showConnectingPill) {
      return { label: 'Connecting…', tone: 'sync' as const }
    }
    if (showPausedPill) {
      return { label: 'Sync paused', tone: 'danger' as const, actionLabel: 'Retry', onAction: read }
    }
    if (showSyncPill) {
      return { label: 'Syncing…', tone: 'sync' as const }
    }
    return null
  }, [read, showConnectingPill, showOfflinePill, showPausedPill, showSyncPill])
  const tools = useCallback(
    (initial: 'files' | 'diff' | 'terminal' | 'output' | 'preview') => {
      show(false)
      flow.open({ name: 'tools', hostId: h.key, id, initial })
    },
    [flow, h.key, id],
  )
  const handleOpenTools = useCallback(
    (initial: 'files' | 'diff', diffId?: string) => {
      flow.open({ name: 'tools', hostId: h.key, id, initial, diffId })
    },
    [flow, h.key, id],
  )

  const isOnline = h.status === 'online'
  const hasActiveRun = Boolean(chat?.runId)
  const replyImageCtx = useMemo(
    () => ({ hostId: h.key, conversationId: id, online: isOnline }),
    [h.key, id, isOnline],
  )
  const conversationArtifactsById = useMemo(() => {
    const map = new Map<string, Artifact>()
    const add = (list?: readonly Artifact[]) => {
      if (!list?.length) return
      for (const a of list) {
        if (a.id && !map.has(a.id)) map.set(a.id, a)
      }
    }
    add(chat?.historyArtifacts)
    if (chat?.messages?.length) {
      for (const m of chat.messages) {
        add(m.artifacts)
        if (m.tools?.length) {
          for (const tool of m.tools) add(tool.artifacts)
        }
      }
    }
    return map.size ? map : undefined
  }, [chat?.historyArtifacts, chat?.messages])
  const boundScheduleTasks = useMemo(
    () => h.tasks.filter((task) => task.kind === 'schedule' && task.conversationId === id).slice(0, 6),
    [h.tasks, id],
  )
  const [taskRunHints, setTaskRunHints] = useState<ReadonlyMap<string, { taskName?: string; trigger?: string }>>(
    EMPTY_TASK_RUN_HINTS,
  )
  useEffect(() => {
    if (!boundScheduleTasks.length) {
      setTaskRunHints(EMPTY_TASK_RUN_HINTS)
      return
    }
    let cancelled = false
    const buildMerged = () => {
      const merged = new Map<string, { taskName?: string; trigger?: string }>()
      for (const task of boundScheduleTasks) {
        const key = `${h.key}:${task.id}:${task.lastRunAt ?? 0}`
        const cached = scheduleRunHintCache.get(key)
        if (!cached) continue
        for (const [uid, info] of cached) merged.set(uid, info)
      }
      return merged.size ? merged : EMPTY_TASK_RUN_HINTS
    }
    setTaskRunHints(buildMerged())
    if (!isOnline) return
    const missing = boundScheduleTasks.filter((task) => {
      const key = `${h.key}:${task.id}:${task.lastRunAt ?? 0}`
      return !scheduleRunHintCache.has(key)
    })
    if (!missing.length) return
    void Promise.all(
      missing.map(async (task) => {
        try {
          const list = await mobile.runs(h.key, task)
          const entries = new Map<string, { taskName: string; trigger?: string }>()
          for (const r of list) {
            if (r.userMessageId) {
              entries.set(r.userMessageId, { taskName: task.name, trigger: r.trigger || task.trigger })
            }
          }
          if (scheduleRunHintCache.size >= 64) {
            const oldest = scheduleRunHintCache.keys().next().value
            if (oldest !== undefined) scheduleRunHintCache.delete(oldest)
          }
          scheduleRunHintCache.set(`${h.key}:${task.id}:${task.lastRunAt ?? 0}`, entries)
        } catch {
          // Best-effort task run lookup; envelopes still parse offline.
        }
      }),
    ).then(() => {
      if (!cancelled) setTaskRunHints(buildMerged())
    })
    return () => {
      cancelled = true
    }
  }, [boundScheduleTasks, h.key, isOnline])
  const prevCompactionsRef = useRef<ReadonlyMap<string, readonly CompactionMarker[]>>(EMPTY_COMPACTIONS_MAP)
  const compactionByMessageId = useMemo(() => {
    const next = groupCompactionsByMessageId(prevCompactionsRef.current, chat?.compactions)
    prevCompactionsRef.current = next
    return next
  }, [chat?.compactions])
  const prevHandoffsRef = useRef<ReadonlyMap<string, readonly AgentHandoff[]>>(EMPTY_HANDOFFS_MAP)
  const handoffByMessageId = useMemo(() => {
    const next = groupHandoffsByMessageId(prevHandoffsRef.current, chat?.agentHandoffs)
    prevHandoffsRef.current = next
    return next
  }, [chat?.agentHandoffs])
  const handleOpenConversation = useCallback(
    (conversationId: string, focusMessageId?: string, targetHostId?: string) => {
      const resolvedHostId = targetHostId || h.key
      if (!conversationId || (resolvedHostId === h.key && conversationId === id)) return
      flow.open({
        name: 'chat',
        hostId: resolvedHostId,
        conversationId,
        ...(focusMessageId ? { messageId: focusMessageId } : {}),
      })
    },
    [flow, h.key, id],
  )
  const handleOpenSubagentHub = useCallback((agentId?: string) => {
    setSubagentHubInitialId(agentId ?? null)
    setSubagentHubOpen(true)
  }, [])
  const askCancel = usePrompt()
  const handleCancelDelegationFromHub = useCallback(
    (taskId: string, name: string) => {
      feedback('select')
      askCancel(
        t('取消这次委派？', 'Cancel delegation?'),
        join(h.label, name) +
          '\n' +
          t(
            '将取消这次委派和它的子任务。其他电脑上的协作仍可能继续。',
            'This cancels the delegation and its subtasks. Collaboration on other computers may continue.',
          ),
        [
          { text: t('返回', 'Back'), style: 'cancel' },
          {
            text: t('取消委派', 'Cancel delegation'),
            style: 'destructive',
            onPress: () => {
              void mobile
                .cancelDelegation(h.key, id, taskId)
                .then(() => notice(t('已取消委派任务', 'Delegation cancelled')))
                .catch((err) => notice(problem(err, t)))
            },
          },
        ],
      )
    },
    [askCancel, feedback, t, h.label, h.key, id, notice],
  )
  const hasInlineSubagentMsgs = useMemo(
    () => hasNativeSubagentMessages(chat?.messages),
    [chat?.messages],
  )
  useEffect(() => {
    if (!menu || !isOnline || !mobile.subagentRoster) return
    let cancelled = false
    void mobile
      .subagentRoster(h.key, id)
      .then((res) => {
        if (!cancelled) setNativeRoster(res.agents)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [menu, isOnline, h.key, id])
  const delegatedThreadList = useMemo(
    () => (chat?.subagents ?? []).filter((d) => Boolean(d.threadId || d.currentTaskId)),
    [chat?.subagents],
  )
  const unifiedSubagentCount = useMemo(() => {
    const ids = new Set<string>()
    for (const d of delegatedThreadList) ids.add(`d:${d.id}`)
    for (const n of nativeRoster) ids.add(`n:${n.id}`)
    return ids.size
  }, [delegatedThreadList, nativeRoster])
  const showSubagentMenuItem = unifiedSubagentCount > 0 || hasInlineSubagentMsgs
  const hostRef = useRef(h)
  hostRef.current = h
  const timelineRef = useRef(timeline)
  timelineRef.current = timeline
  const archivedRef = useRef(Boolean(chat?.archived))
  archivedRef.current = Boolean(chat?.archived)
  const runIdRef = useRef(chat?.runId)
  runIdRef.current = chat?.runId

  // Active-turn follow-up queue (T3 Code Mobile pattern): messages sent while a turn runs
  // wait in an ordered per-thread queue and dispatch automatically once the turn settles.
  const queueKey = useMemo(
    () => deviceFollowUpScope(h, id),
    [h.key, h.environmentId, h.hostKeyId, h.status, id],
  )
  const queuedItems = useSyncExternalStore(
    subscribeFollowUpQueue,
    useCallback(() => getQueuedFollowUps(queueKey), [queueKey]),
  )
  const drainingQueueRef = useRef(false)

  const handleSendPrompt = useCallback(
    (prompt: string) => {
      const clean = prompt.trim()
      if (!clean) return
      const currentHost = hostRef.current
      if (currentHost.status === 'online' && currentHost.writable && !archivedRef.current) {
        const hasInFlight = currentHost.deliveries.some(
          (d) =>
            d.conversationId === id &&
            d.command === 'chat_send_message' &&
            (d.state === 'sending' || d.state === 'unknown'),
        )
        if (runIdRef.current || hasInFlight) {
          if (!canEnqueueFollowUp(queueKey)) {
            notice(t('队列已满，请先处理待发消息。', 'Queue full. Review queued messages first.'))
            return
          }
          feedback('confirm')
          enqueueFollowUp(queueKey, { text: clean, uploads: [] })
          return
        }
        const msgId = createClientMessageId()
        const targetOutbox = localOutboxScope(currentHost.key, currentHost.environmentId, id)
        const afterMessageId = currentHost.chats[id]?.messages.at(-1)?.id
        beginLocalSend(targetOutbox, {
          messageId: msgId,
          text: clean,
          uploads: [],
          createdAt: Date.now(),
          afterMessageId,
        })
        feedback('confirm')
        timelineRef.current.jumpLatest(!reduceMotion)
        let discardImmediate = false
        void mobile
          .send(currentHost.key, id, clean, [], undefined, undefined, msgId)
          .catch((err) => {
            const code = errorCode(err) || (err instanceof Error ? err.message : '')
            if (code === 'UNKNOWN') return
            const snap = routesOf(mobile.snapshot()).find((x) => x.key === currentHost.key)
            const recorded =
              snap?.deliveries.some((d) => d.messageId === msgId) ||
              snap?.chats[id]?.messages.some((m) => m.id === msgId)
            if (!recorded) discardImmediate = true
            notice(problem(err, t))
          })
          .finally(() => {
            if (discardImmediate) endLocalSend(targetOutbox, msgId)
            else settleLocalSend(targetOutbox, msgId)
          })
        return
      }
      feedback('select')
      const current = draftText(currentHost, id)
      const next = current.trim() ? `${current.trimEnd()}\n\n${clean}` : clean
      replaceLiveDraft(currentHost, id, next, true)
      notice(t('已填入输入框', 'Added to input'))
    },
    [id, queueKey, feedback, reduceMotion, notice, t],
  )

  const handleQuote = useCallback(
    (content: string) => {
      const cleaned = content.replace(/\r\n?/g, '\n').trim()
      if (!cleaned) return
      const rawLines = cleaned.split('\n')
      let excerpt = rawLines.slice(0, 6).join('\n')
      if (excerpt.length > 320) excerpt = excerpt.slice(0, 317).trimEnd() + '…'
      else if (rawLines.length > 6) excerpt += '\n…'
      feedback('select')
      quoteIntoLiveDraft(hostRef.current, id, excerpt)
    },
    [id, feedback],
  )

  useEffect(() => {
    if (!chat?.runId && interruptingQueue) setInterruptingQueue(false)
  }, [chat?.runId, interruptingQueue])

  useEffect(() => {
    if (!queuedItems.length && queueSheetOpen) setQueueSheetOpen(false)
  }, [queuedItems.length, queueSheetOpen])

  const offerToDesktop = useCallback(
    (item: QueuedFollowUp, mode: 'queue' | 'steer') => {
      const key = hostRef.current.key
      const latest = routesOf(mobile.snapshot()).find((host) => host.key === key)
      const deliver = mode === 'steer' ? mobile.steer : mobile.followUp
      const runId = chat?.runId
      const active = latest?.chats[id]
      if (
        !deliver || !runId || runIdRef.current !== runId || !latest || latest.status !== 'online' || !latest.writable ||
        deviceFollowUpScope(latest, id) !== queueKey || active?.runId !== runId ||
        active.archived || turnRef.current.stopping || latest.pending.some(p => p.conversationId === id) ||
        !canInjectFollowUp(active.agentId, item)
      ) return false
      void offerFollowUp(
        queueKey,
        item,
        (injectionId) => deliver(key, id, item.text, item.uploads, injectionId),
        { runId, mode },
      ).then((result) => {
        if (deviceFollowUpScope(hostRef.current, id) !== queueKey || result === 'stale') return
        if (result === 'paused') {
          notice(t('任务状态已变，消息未发送。可在待发队列中恢复。', 'Task changed. Message not sent. Restore it from the queue.'))
        } else if (result === 'uncertain') {
          notice(t('未收到电脑回执，已保留副本。请先核对对话。', 'No receipt. Check the conversation before resending.'))
        } else if (result === 'accepted') {
          if (mode === 'steer') {
            notice(t('电脑已收到引导', 'Computer received your guidance'))
            timelineRef.current.jumpLatest(!reduceMotion)
          } else {
            notice(t('已在电脑排队', 'Queued on computer'))
          }
        } else if (mode === 'steer') {
          notice(t('当前任务不支持引导，已保留排队。', 'Guidance unavailable. Kept in queue.'))
        }
      })
      return true
    },
    [queueKey, id, chat?.runId, notice, t, reduceMotion],
  )

  const canGuide = useCallback(
    (item: QueuedFollowUp) => Boolean(
      chat?.runId && !pending.length && !turn.stopping && !interruptingQueue &&
      h.status === 'online' && h.writable && mobile.steer && !item.host && canInjectFollowUp(chat.agentId, item)
    ),
    [chat?.runId, chat?.agentId, pending.length, turn.stopping, interruptingQueue, h.status, h.writable],
  )

  const guideQueued = useCallback(
    (itemId: string) => {
      const entry = getQueuedFollowUps(queueKey).find((item) => item.id === itemId)
      if (!entry || !canGuide(entry)) return
      if (!offerToDesktop(entry, 'steer')) {
        notice(t('当前任务已变更，消息仍在队列中。', 'The active turn changed. Your message is still queued.'))
        return
      }
      feedback('select')
      setQueueSheetOpen(false)
    },
    [queueKey, feedback, offerToDesktop, canGuide, notice, t],
  )

  useEffect(() => {
    if (!chat || !queuedItems.some(item => item.offered)) return
    const settled = !chat.runId && !loading && mobile.canReleaseFollowUp(h.key, h.environmentId, id)
    reconcileFollowUps(queueKey, chat.messages, chat.runId, settled)
  }, [queueKey, queuedItems, h, chat, id, loading])

  useEffect(() => {
    if (!chat?.restoredQueuedTexts?.length || !mobile.drainRestoredQueuedTexts) return
    const restored = mobile.drainRestoredQueuedTexts(h.key, id)
    if (!restored.length) return
    const currentHost = hostRef.current
    void flushLiveDraft(currentHost, id).then(() => {
      const previous = draftText(currentHost, id)
      const block = restored.join('\n\n')
      const merged = previous.trim() ? `${block}\n\n${previous.trimStart()}` : block
      replaceLiveDraft(currentHost, id, merged, true)
      acknowledgeRestoredFollowUps(queueKey, restored)
    })
  }, [chat?.restoredQueuedTexts, h.key, id, queueKey])

  const handleQueueFollowUp = useCallback(
    (
      queued: { text: string; uploads: Host['uploads'][string]; skillId?: string; skillName?: string },
      mode: ActiveTurnSendMode,
    ) => {
      const current = hostRef.current
      const latest = routesOf(mobile.snapshot()).find((route) => route.key === current.key)
      if (
        !latest || deviceFollowUpScope(latest, id) !== queueKey || latest.status !== 'online' ||
        !latest.writable || !latest.chats[id] || latest.chats[id].archived ||
        latest.chats[id].runId !== chat?.runId || runIdRef.current !== chat?.runId ||
        latest.pending.some((p) => p.conversationId === id)
      ) return 'stale' as const
      if (!canEnqueueFollowUp(queueKey)) return false
      if (mode === 'interrupt') {
        const cur = turnRef.current
        if (!runIdRef.current || !cur.canStop || cur.stopping || !cur.requestStop) return 'stale' as const
        const priority = enqueueFollowUp(queueKey, queued, mode)
        setInterruptingQueue(true)
        cur.requestStop(() => {
          pauseFollowUp(queueKey, priority)
          if (deviceFollowUpScope(hostRef.current, id) === queueKey) setInterruptingQueue(false)
        })
        return true
      }
      const empty = getQueuedFollowUps(queueKey).length === 0
      const item = enqueueFollowUp(queueKey, queued)
      if (mode === 'steer' || empty) offerToDesktop(item, mode)
      return true
    },
    [queueKey, offerToDesktop, id, chat?.runId],
  )

  const editQueuedItem = useCallback(
    (itemId: string) => {
      const currentHost = hostRef.current
      if (deviceFollowUpScope(currentHost, id) !== queueKey) return
      feedback('select')
      void restoreFollowUp(queueKey, itemId, async item => {
        if (item.uploads.length) {
          if (currentHost.uploads[id]?.length) throw Error('ATTACHMENTS')
          await mobile.draftUploads(currentHost.key, id, item.uploads, null)
        }
        await flushLiveDraft(currentHost, id)
        const existing = draftText(currentHost, id)
        const restored = item.text && existing.trim()
          ? `${item.text.trimEnd()}\n\n${existing.trimStart()}`
          : item.text || existing
        replaceLiveDraft(currentHost, id, restored, true)
      }).then(done => {
        if (done && deviceFollowUpScope(hostRef.current, id) === queueKey) setQueueSheetOpen(false)
      }).catch(error => notice(error?.message === 'ATTACHMENTS'
        ? t('请先处理输入框里的附件。待发消息已保留。', 'Clear the draft attachments first. Your queued message is safe.')
        : t('恢复失败，消息和附件已保留。', 'Could not restore. Your message and files were kept.')))
    },
    [queueKey, id, feedback, notice, t],
  )

  useEffect(() => {
    const head = readyFollowUp(queuedItems)
    if (!head || drainingQueueRef.current) return
    if (chat?.runId || chat?.archived || pending.length > 0) return
    if (h.status !== 'online' || !h.writable) return
    const unsettled = h.deliveries.find(
      (d) => d.conversationId === id && d.command === 'chat_send_message' && d.state === 'unknown',
    )
    if (unsettled) {
      void mobile.reconcile(h.key, unsettled.id).catch(() => {})
      return
    }
    if (!composeState(h, id, stage, head.skillId, head.text).eligible) return

    if (!mobile.canReleaseFollowUp(h.key, h.environmentId, id)) return
    const popped = removeQueuedFollowUp(queueKey, head.id)
    if (!popped) return
    drainingQueueRef.current = true
    const msgId = createClientMessageId()
    const afterMessageId = chat?.messages.at(-1)?.id
    beginLocalSend(outboxKey, {
      messageId: msgId,
      text: popped.text,
      uploads: popped.uploads,
      createdAt: Date.now(),
      afterMessageId,
    })
    timelineRef.current.jumpLatest(!reduceMotion)
    let discardImmediate = false
    void mobile
      .send(h.key, id, popped.text, popped.uploads, popped.skillId, undefined, msgId)
      .then(() => {
        feedback('confirm')
      })
      .catch((err) => {
        const code = errorCode(err) || (err instanceof Error ? err.message : '')
        if (code === 'UNKNOWN') return
        const latestHost = routesOf(mobile.snapshot()).find((x) => x.key === h.key)
        const recorded =
          latestHost?.deliveries.some((d) => d.messageId === msgId) ||
          latestHost?.chats[id]?.messages.some((m) => m.id === msgId)
        if (!recorded) {
          discardImmediate = true
          // A preflight failure without a journal entry would otherwise put
          // this effect into a tight retry loop on the next store update.
          requeueFrontFollowUp(queueKey, { ...popped, host: 'paused' })
          notice(problem(err, t))
        }
      })
      .finally(() => {
        if (discardImmediate) endLocalSend(outboxKey, msgId)
        else settleLocalSend(outboxKey, msgId)
        drainingQueueRef.current = false
      })
  }, [
    queuedItems,
    queueKey,
    outboxKey,
    chat?.runId,
    chat?.archived,
    pending.length,
    h,
    id,
    reduceMotion,
    feedback,
    notice,
    t,
  ])

  const prevRowLayoutsRef = useRef<ReadonlyMap<string, InvertedRowLayout>>(new Map())
  const rowLayouts = useMemo(() => {
    const next = computeInvertedRowLayouts(messages, hasMore, prevRowLayoutsRef.current)
    prevRowLayoutsRef.current = next
    return next
  }, [messages, hasMore])

  // Stabilize host/hosts references for MessageRow cells on identity & bot-roster fields only,
  // so 25fps streaming token deltas never invalidate React.memo on settled historical rows.
  const stableHostsRef = useRef<readonly Host[]>(hosts)
  const stableHosts = useMemo(() => {
    const prev = stableHostsRef.current
    if (
      prev.length === hosts.length &&
      prev.every((a, idx) => {
        const b = hosts[idx]!
        return (
          a.key === b.key &&
          a.label === b.label &&
          a.environmentId === b.environmentId &&
          a.status === b.status &&
          a.bots === b.bots
        )
      })
    ) {
      return prev
    }
    stableHostsRef.current = hosts
    return hosts
  }, [hosts])

  const stableCurrentHostRef = useRef<Host>(h)
  const stableCurrentHost = useMemo(() => {
    const prev = stableCurrentHostRef.current
    if (
      prev.key === h.key &&
      prev.label === h.label &&
      prev.environmentId === h.environmentId &&
      prev.status === h.status &&
      prev.bots === h.bots
    ) {
      return prev
    }
    stableCurrentHostRef.current = h
    return h
  }, [h.key, h.label, h.environmentId, h.status, h.bots])

  const messagesRef = useRef(messages)
  messagesRef.current = messages
  const firstAssistantBlankStreaming =
    messages[0]?.role === 'assistant' &&
    Boolean(messages[0]?.streaming) &&
    !messages[0]?.content.trim()

  const canSwitchRuntime =
    !botId && !chat?.archived && isOnline && h.writable && Boolean(mobile.setRuntime)

  const item = useCallback(
    ({ item: m, index }: { item: Message; index: number }) => {
      const enteredAt = knownIdsRef.current.live.get(m.id)
      const animateEntry = enteredAt != null && Date.now() - enteredAt < 1200
      const rowLayout = rowLayouts.get(m.id)
      const prevChronologicalMessage = messagesRef.current[index + 1]
      const isTrailingUser =
        m.role === 'user' && (index === 0 || (index === 1 && firstAssistantBlankStreaming))
      return (
        <MessageRow
          m={m}
          prevChronologicalMessage={prevChronologicalMessage}
          gap={rowLayout?.gap ?? 8}
          showTimestamp={rowLayout?.showTimestamp ?? false}
          isFirstChronological={rowLayout?.isFirstChronological ?? false}
          isTrailingUser={isTrailingUser}
          hasActiveRun={hasActiveRun}
          id={id}
          online={isOnline}
          writable={h.writable}
          bot={bot}
          bots={stableCurrentHost.bots}
          botInk={tint?.ink}
          wideBubble={wideBubble}
          hostId={stableCurrentHost.key}
          hostLabel={stableCurrentHost.label}
          currentHost={stableCurrentHost}
          hosts={stableHosts}
          highlight={highlight && anchor === m.id}
          deliveryIssue={m.role === 'user' ? deliveryIssuesByMessageId.get(m.id) : undefined}
          delegations={subagentPlacement.byMessageId.get(m.id)}
          delegationIndex={delegationIndex}
          compactions={compactionByMessageId.get(m.id)}
          handoffs={handoffByMessageId.get(m.id)}
          taskRunHint={m.role === 'user' ? taskRunHints.get(m.id) : undefined}
          showProgress={!!m.streaming && !hasActiveRun}
          animateEntry={animateEntry}
          onOpenTools={handleOpenTools}
          onOpenFile={setPreviewFile}
          onOpenMemoryAttachment={setMemoryAttachment}
          onOpenConversation={handleOpenConversation}
          onOpenSubagentHub={handleOpenSubagentHub}
          onSendPrompt={handleSendPrompt}
          onQuote={!chat?.archived ? handleQuote : undefined}
          onSelectText={setSelectMessage}
          onOpenActions={setActionMessage}
        />
      )
    },
    [
      firstAssistantBlankStreaming,
      id,
      h.writable,
      stableCurrentHost,
      stableHosts,
      isOnline,
      anchor,
      highlight,
      bot,
      tint?.ink,
      wideBubble,
      deliveryIssuesByMessageId,
      subagentPlacement.byMessageId,
      delegationIndex,
      compactionByMessageId,
      handoffByMessageId,
      taskRunHints,
      rowLayouts,
      hasActiveRun,
      chat?.archived,
      handleOpenTools,
      handleOpenConversation,
      handleOpenSubagentHub,
      handleSendPrompt,
      handleQuote,
    ],
  )

  const dock = useComputerDock(!!answeringInput || recording || !!composerPopover, extraPad)
  const openDetails = () => botId ? flow.open({ name: 'bot', hostId: h.key, id: botId }) : openMenu()
  const listContentContainerStyle = useMemo(
    () => ({
      flexGrow: 1,
      justifyContent: 'flex-end' as const,
      paddingTop: chatFrame.start,
      paddingHorizontal: extraPad,
    }),
    [extraPad],
  )

  const handleContainerLayout = useCallback(
    (e: { nativeEvent: { layout: { height: number } } }) => {
      const next = shouldUpdateViewportState(
        viewportRef.current,
        e.nativeEvent.layout.height,
        hasRelevantRef.current,
      )
      if (next !== null) resize(next)
    },
    [],
  )
  const handleControlsLayout = useCallback((event: { nativeEvent: { layout: { height: number } } }) => {
    const nextH = Math.round(event.nativeEvent.layout.height)
    measureControls((prev) => (nextH === 0 ? (prev === 0 ? prev : 0) : Math.abs(prev - nextH) >= 4 ? nextH : prev))
  }, [])
  const handleListLayout = useCallback((event: { nativeEvent: { layout: { height: number } } }) => {
    timelineRef.current.viewport.current = event.nativeEvent.layout.height
  }, [])
  const handleScrollEndDrag = useCallback(
    ({
      nativeEvent,
    }: {
      nativeEvent: {
        contentOffset: { y: number }
        contentSize: { height: number }
        layoutMeasurement: { height: number }
      }
    }) => {
      timelineRef.current.moving.current = false
      timelineRef.current.scroll(nativeEvent.contentOffset.y, nativeEvent.layoutMeasurement.height)
      checkAutoLoadOlder(
        nativeEvent.contentOffset.y,
        nativeEvent.contentSize.height,
        nativeEvent.layoutMeasurement.height,
      )
    },
    [checkAutoLoadOlder],
  )
  const handleMomentumScrollBegin = useCallback(() => {
    timelineRef.current.moving.current = true
  }, [])
  const handleMomentumScrollEnd = useCallback(
    ({
      nativeEvent,
    }: {
      nativeEvent: {
        contentOffset: { y: number }
        contentSize: { height: number }
        layoutMeasurement: { height: number }
      }
    }) => {
      timelineRef.current.moving.current = false
      timelineRef.current.scroll(nativeEvent.contentOffset.y, nativeEvent.layoutMeasurement.height)
      checkAutoLoadOlder(
        nativeEvent.contentOffset.y,
        nativeEvent.contentSize.height,
        nativeEvent.layoutMeasurement.height,
      )
    },
    [checkAutoLoadOlder],
  )
  const handleContentSizeChange = useCallback((_: number, nextHeight: number) => {
    contentHeightRef.current = nextHeight
  }, [])
  const handleScroll = useCallback(
    ({
      nativeEvent,
    }: {
      nativeEvent: {
        contentOffset: { y: number }
        contentSize: { height: number }
        layoutMeasurement: { height: number }
      }
    }) => {
      timelineRef.current.scroll(nativeEvent.contentOffset.y, nativeEvent.layoutMeasurement.height)
      checkAutoLoadOlder(
        nativeEvent.contentOffset.y,
        nativeEvent.contentSize.height,
        nativeEvent.layoutMeasurement.height,
      )
    },
    [checkAutoLoadOlder],
  )
  const handleJumpLatest = useCallback(() => {
    timelineRef.current.jumpLatest(!reduceMotion)
  }, [reduceMotion])

  const hasMessages = messages.length > 0
  const hasPending = pending.length > 0
  const headerIndicatorSince = turn.activity.needsHeaderIndicator
    ? thread?.updatedAt || chat?.updatedAt
    : undefined

  const listFooter = useMemo(() => {
    const showForkOrigin = !chat?.hasMore && Boolean(chat?.forkedFrom)
    const showHandoffBanner = Boolean(chat?.movedTo || chat?.linkOrigin)
    if (!chat?.warning && !older.busy && !chat?.hasMore && !showForkOrigin && !showHandoffBanner) return undefined
    return (
      <View>
        {chat?.warning && (
          <Txt style={{ color: c.danger, paddingHorizontal: 16, paddingVertical: 12 }}>
            {chat.warning}
          </Txt>
        )}
        {older.busy && <OlderHistorySkeleton />}
        {!older.busy && chat?.hasMore && (
          <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
            <Button
              label={
                olderError
                  ? olderError + ' · ' + t('重试', 'Retry')
                  : t('查看更早的消息', 'Load older messages')
              }
              variant={olderError ? 'secondary' : 'plain'}
              disabled={!isOnline}
              onPress={loadOlder}
            />
          </View>
        )}
        {showHandoffBanner && (
          <HandoffNoticeBanner
            movedTo={chat?.movedTo}
            linkOrigin={chat?.linkOrigin}
            hosts={hosts}
            currentHost={h}
            onOpenConversation={handleOpenConversation}
          />
        )}
        {showForkOrigin && chat?.forkedFrom && (
          <ForkOriginDivider forkedFrom={chat.forkedFrom} onOpenConversation={handleOpenConversation} />
        )}
      </View>
    )
  }, [
    chat?.warning,
    older.busy,
    chat?.hasMore,
    chat?.forkedFrom,
    chat?.movedTo,
    chat?.linkOrigin,
    olderError,
    isOnline,
    loadOlder,
    hosts,
    h,
    handleOpenConversation,
    c.danger,
    t,
  ])

  const isOffline = h.status === 'offline'
  const showRequestNotice = (!!page.fromEvent || !!page.interactionId) && !hasRelevant
  const requestNoticeHost = showRequestNotice ? h : undefined
  const showMissingAnchor = !!anchor && !requestVisible && !loading && !exists
  const hasHeaderSubagents = subagentPlacement.headerSubagents.length > 0
  const showStartEmpty =
    chatLoaded &&
    !hasMessages &&
    !loading &&
    !hasPending &&
    !hasActiveRun &&
    !hasHeaderSubagents &&
    !requestNoticeHost &&
    !showMissingAnchor
  const suggest = showStartEmpty && focused && h.writable && !chat?.archived && !thread?.archived &&
    !keyboard && !recording && !composerPopover && !runtimeOpen && !menu && !hasDraft() &&
    (!thread || desktopThreadFilter(h, botId)(thread))
  const setId = thread?.setId || chat?.setId
  const projectId = thread?.projectId || chat?.projectId
  const starterAgent = chat?.agentId || thread?.agent || chat?.agent || bot?.agent
  const starter = suggest ? starterTarget(h, id, starterAgent, botId, projectId, setId) : ''
  const liveStarter = useRef(starter)
  useLayoutEffect(() => {
    liveStarter.current = starter
    return () => { liveStarter.current = '' }
  }, [starter])
  const fillPrompt = useCallback((value: string) => {
    if (!starter || liveStarter.current !== starter || !value.trim()) return
    fillLiveStarter(hostRef.current, id, value)
  }, [starter, id])
  const botEmptySubtitle = useMemo(() => {
    const modelShort = shortModelLabel(chat?.model)
    const agentName = formatAgentName(bot?.agent) || agent
    return join(agentName, modelShort && modelShort !== agentName ? modelShort : undefined) || h.label
  }, [bot?.agent, agent, chat?.model, h.label])
  const listHeader = useMemo(() => {
    const showSkeleton = loading && !chatLoaded && !hasMessages
    const showOfflineEmpty = !loading && !chatLoaded && isOffline && !hasPending && !hasMessages
    if (
      !showSkeleton &&
      !showOfflineEmpty &&
      !hasHeaderSubagents &&
      !turn.activity.needsHeaderIndicator &&
      !requestNoticeHost &&
      !showMissingAnchor
    ) {
      return undefined
    }
    return (
      <View>
        {showSkeleton && <ChatSkeleton />}
        {showOfflineEmpty && (
          <Empty
            icon={MessageCircle}
            title={t('本机暂无对话记录', 'No local history')}
            body={t('可以先写草稿，重新连接后继续。', 'You can draft a message while offline.')}
          />
        )}
        {hasHeaderSubagents && (
          <DelegationGroup
            hostKey={h.key}
            hostLabel={h.label}
            online={isOnline}
            writable={h.writable}
            hasActiveRun={hasActiveRun}
            id={id}
            agents={subagentPlacement.headerSubagents}
          />
        )}
        {turn.activity.needsHeaderIndicator && (
          <View style={{ paddingHorizontal: 16, paddingTop: bot ? 8 : 12, paddingBottom: 4 }}>
            <LiveTurnIndicator
              label={turn.activity.label}
              detail={turn.activity.detail}
              since={headerIndicatorSince}
              retryAtMs={turn.activity.retryAtMs}
              leading={bot ? <BotFace bot={bot} size={20} /> : undefined}
              divider={Boolean(bot)}
              color={
                turn.activity.phase === 'retry'
                  ? c.warning
                  : turn.activity.phase === 'compacting' || turn.activity.phase === 'connecting'
                    ? c.indigo
                    : (tint?.ink ?? c.accent)
              }
            />
          </View>
        )}
        {requestNoticeHost && <RequestNotice h={requestNoticeHost} page={page} answered={answered} />}
        {showMissingAnchor && (
          <Txt kind="meta" style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
            {t(
              '原消息已删除或不在当前窗口。',
              'The original message was removed or is outside this window.',
            )}
          </Txt>
        )}
      </View>
    )
  }, [
    loading,
    chatLoaded,
    hasMessages,
    hasPending,
    hasHeaderSubagents,
    isOffline,
    isOnline,
    hasActiveRun,
    h.key,
    h.label,
    h.writable,
    id,
    subagentPlacement.headerSubagents,
    turn.activity,
    headerIndicatorSince,
    bot,
    c.warning,
    c.indigo,
    c.accent,
    tint?.ink,
    requestNoticeHost,
    page,
    answered,
    showMissingAnchor,
    t,
  ])

  const hasWorkProgress = Boolean(
    chat?.todos?.length ||
      chat?.plan?.plan?.trim() ||
      chat?.plan?.mode === 'plan' ||
      (chat?.goal && (chat.goal.objective?.trim() || chat.goal.criteria.length > 0)),
  )

  return (
    <>
      <ComputerChatHeader
        title={title}
        onBack={flow.back}
        onTitle={openDetails}
        model={chat?.model || runtimeLabel || agent || t('默认模型','Default model')}
        effort={chat?.reasoningEffort}
        target={runtimeTarget}
        pick={canSwitchRuntime ? pickRuntime : undefined}
        quick={needsHostAction ? <HostAction host={h} compact /> : inlineFiles ?
          <MotionPress accessibilityRole="button" accessibilityLabel={t('项目文件','Project files')}
            onPress={() => tools('files')}
            style={({pressed})=>({width:36,height:40,alignItems:'center',justifyContent:'center',borderRadius:corners.pill,backgroundColor:pressed?c.hover:'transparent'})}>
            <FolderOpen size={19} strokeWidth={1.85} color={c.text}/>
          </MotionPress> : undefined}
        more={[
          {icon:Info,label:t('会话详情','Conversation details'), detail:join(owner !== title && owner,h.label),run:openMenu},
          stage >= 2 && (!inlineFiles || needsHostAction) &&
            {icon:FolderOpen,label:t('项目文件','Project files'),run:()=>tools('files')},
          stage >= 2 && {icon:FolderGit2, label:t('当前改动','Current changes'),run:()=>tools('diff')},
          stage >= 3 && h.full && h.writable && isOnline &&
            {icon: Terminal, label:t('交互终端','Terminal'), run:()=>tools('terminal')},
          stage >= 2 && {icon:FileText, label:t('只读输出','Read-only output'),run:()=>tools('output')},
          canSwitchRuntime && {icon:Cpu,label:t('切换代理与模型','Agent & model'),run:openRuntimePicker},
          {icon:RefreshCw,label:t('刷新对话','Refresh'),divider:true,run:()=>void read()},
        ]}
      />
      {chat?.delegationParent && (
        <View
          style={{
            paddingHorizontal: 16 + extraPad,
            paddingTop: 2,
            paddingBottom: 6,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderColor: c.border,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(
              `返回父对话 ${chat.delegationParent.title}`,
              `Back to parent thread ${chat.delegationParent.title}`,
            )}
            hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
            onPress={() => {
              feedback('select')
              handleOpenConversation(chat.delegationParent!.conversationId)
            }}
            style={({ pressed }) => [
              styles.row,
              {
                gap: 6,
                minHeight: 30,
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: corners.pill,
                borderCurve: 'continuous',
                backgroundColor: pressed ? c.hover : c.surface,
                borderWidth: StyleSheet.hairlineWidth,
                borderColor: c.border,
              },
            ]}
          >
            <CornerUpLeft size={13} strokeWidth={2} color={c.accent} />
            <Txt
              kind="meta"
              numberOfLines={1}
              style={{ flex: 1, fontSize: 12.5, fontWeight: '500', color: c.text }}
            >
              {t(
                `返回父对话 · ${chat.delegationParent.title}`,
                `Parent thread · ${chat.delegationParent.title}`,
              )}
            </Txt>
            <ChevronRight size={13} strokeWidth={2} color={c.muted} />
          </Pressable>
        </View>
      )}
      <View style={chatStyles.flex1} onLayout={handleContainerLayout}>
        <View style={chatStyles.flex1} onTouchStart={dock.leaveEditor}>
          <ConversationSyncPill
            visible={Boolean(pill)}
            label={pill?.label}
            tone={pill?.tone}
            actionLabel={pill?.actionLabel}
            onAction={pill?.onAction}
          />
          <MissedAnchorBanner missed={missed} anchor={anchor} onRetry={timeline.retry} />
          <LiveTurnActivityContext.Provider value={turn.activity}>
            <ReplyFileHandlerContext.Provider value={setPreviewFile}>
              <ReplyArtifactsContext.Provider value={conversationArtifactsById}>
                <ReplyImageContext.Provider value={replyImageCtx}>
                  <FlatList
                    ref={ref}
                    inverted
                    style={chatStyles.flex1}
                    contentContainerStyle={listContentContainerStyle}
                    data={messages}
                    keyExtractor={messageKeyExtractor}
                    renderItem={item}
                    CellRendererComponent={timeline.Cell}
                    maintainVisibleContentPosition={mark ? MAINTAIN_VISIBLE_POSITION : undefined}
                    directionalLockEnabled
                    onLayout={handleListLayout}
                    onScrollToIndexFailed={timeline.failed}
                    onScrollBeginDrag={timeline.drag}
                    onScrollEndDrag={handleScrollEndDrag}
                    onMomentumScrollBegin={handleMomentumScrollBegin}
                    onMomentumScrollEnd={handleMomentumScrollEnd}
                    maxToRenderPerBatch={4}
                    updateCellsBatchingPeriod={32}
                    initialNumToRender={7}
                    windowSize={5}
                    keyboardShouldPersistTaps="handled"
                    keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
                    contentInsetAdjustmentBehavior="never"
                    automaticallyAdjustKeyboardInsets={false}
                    onContentSizeChange={handleContentSizeChange}
                    onScroll={handleScroll}
                    scrollEventThrottle={16}
                    ListFooterComponent={listFooter}
                    ListHeaderComponent={listHeader}
                  />
                </ReplyImageContext.Provider>
              </ReplyArtifactsContext.Provider>
            </ReplyFileHandlerContext.Provider>
          </LiveTurnActivityContext.Provider>
          {showStartEmpty && <ChatPaper/>}
          {showStartEmpty && (
            <ChatEmptyCanvas
              bot={bot}
              tintHalo={tint?.halo}
              title={title}
              projectName={owner}
              botSubtitle={botEmptySubtitle}
              archived={Boolean(chat?.archived)}
              extraPad={extraPad}
              seed={suggest && !botId ? desktopSeed(h, setId ? h.sets.find(g => g.id === setId) :
                h.projects.find(g => g.id === projectId), !!setId, zh) : undefined}
              suggestions={suggest ? desktopStarters(h, {
                group: setId || projectId, set: !!setId, bot: botId, current: id,
                agent: starterAgent,
              }, zh) : undefined}
              onSelectPrompt={fillPrompt}
            />
          )}
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: 0,
              height: 26,
              backgroundImage: easedBackdropGradient(c.bg, 96),
            }}
          />
          <JumpToLatestOverlay
            mark={mark}
            messages={messages}
            answeringInput={answeringInput}
            hasActiveRun={hasActiveRun}
            onJumpLatest={handleJumpLatest}
          />
          {composerPopover && (
            <View
              pointerEvents="box-none"
              style={{
                position: 'absolute',
                left: 16 + extraPad,
                right: 16 + extraPad,
                bottom: 6,
                zIndex: 20,
              }}
            >
              {composerPopover}
            </View>
          )}
        </View>
        <View style={{ paddingHorizontal: extraPad }} onLayout={handleControlsLayout}>
          {relevant.map((p, i) => (
            <Question
              key={forms[i]}
              host={h}
              p={p}
              visible={keys[i] === selected}
              expanded={answering && keys[i] === activeRequest}
              toggle={() => toggleRequest(keys[i])}
              next={next ? () => toggleRequest(next) : undefined}
              index={i}
              count={keys.length}
              viewport={viewport}
              keyboard={keyboard}
              stop={answeringInput && chat?.runId === p.runId ? turn.stop : undefined}
              stopping={chat?.runId === p.runId && !!turn.stopping}
              complete={() => acknowledge(p.interactionId)}
            />
          ))}
          {!!chat?.hookWarning && (
            <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ color: c.warning, paddingHorizontal: 16, paddingBottom: 4 }}>
              {t(`Hook 警告 · ${chat.hookWarning}`, `Hook warning · ${chat.hookWarning}`)}
            </Txt>
          )}
          {!hasRelevant && hasWorkProgress && (
            <WorkProgressStrip
              hostKey={h.key}
              conversationId={id}
              writable={h.writable}
              online={isOnline}
              todos={chat?.todos}
              plan={chat?.plan}
              goal={chat?.goal}
              running={hasActiveRun}
            />
          )}
          {queuedItems.length > 0 && (
            <QueuedFollowUpBar
              items={queuedItems}
              running={hasActiveRun}
              waitingOnPrompt={hasPending}
              interrupting={interruptingQueue || Boolean(turn.stopping)}
              canGuide={canGuide}
              onGuide={guideQueued}
              onEditFirst={() => {
                if (queuedItems[0]) editQueuedItem(queuedItems[0].id)
              }}
              onOpenQueue={() => {
                Keyboard.dismiss()
                setQueueSheetOpen(true)
              }}
            />
          )}
        </View>
        <View style={answeringInput ? { display: 'none' } : undefined}>
          <ComposerPopoverContext.Provider value={setComposerPopover}>
            <Composer
              host={composerHost}
              id={id}
              viewport={answeringInput ? viewport : Math.max(0, viewport - controlHeight)}
              recording={recording}
              onRecordingChange={setRecording}
              onStop={turn.triggerStop}
              canStop={turn.canStop}
              stopping={!!turn.stopping}
              approvalActive={approvalActive}
              dock={dock.reserve}
              focusChanged={dock.focus}
              onOpenInfo={openMenu}
              onOpenRuntime={canSwitchRuntime ? openRuntimePicker : undefined}
              onQueueFollowUp={handleQueueFollowUp}
              onSent={handleJumpLatest}
            />
          </ComposerPopoverContext.Provider>
        </View>
        {dock.overlay}
      </View>
      {menu && (
        <Sheet title={title} close={() => show(false)}>
          <View style={styles.pad}>
            <SurfaceCard style={{ padding: 14, gap: 10 }}>
              <View style={{ gap: 2 }}>
                <Txt kind="meta">{t('对话来源', 'Conversation source')}</Txt>
                <Txt kind="label" selectable>
                  {join(
                    owner !== title && owner,
                    h.label,
                    agent,
                    shortModelLabel(chat?.model),
                    formatEffortLabel(chat?.reasoningEffort),
                  )}
                </Txt>
              </View>
              {chat?.contextUsage && <ContextUsageCard usage={chat.contextUsage} />}
              {!!chat?.runId && (
                <View style={[styles.row, { justifyContent: 'space-between', paddingTop: 4 }]}>
                  <Txt kind="meta">{t('当前状态', 'Current status')}</Txt>
                  {turn.activity.phase !== 'idle' && turn.activity.phase !== 'approval' && turn.activity.phase !== 'question' ? (
                    <LiveTurnIndicator
                      label={turn.activity.label}
                      since={thread?.updatedAt || chat?.updatedAt}
                      color={turn.activity.phase === 'tool' ? c.sky : c.accent}
                      compact
                    />
                  ) : (
                    <RunStatus
                      value={pending.length ? 'Waiting' : 'Working'}
                      since={pending.length ? undefined : thread?.updatedAt || chat?.updatedAt}
                    />
                  )}
                </View>
              )}
              {!!chat?.cwd && (
                <View style={{ gap: 2, paddingTop: 2 }}>
                  <Txt kind="meta">{t('工作目录', 'Working directory')}</Txt>
                  <Txt kind="mono" selectable style={{ color: c.secondary }}>
                    {chat.cwd}
                  </Txt>
                </View>
              )}
            </SurfaceCard>
          </View>
          {botId && (
            <Row
              icon={Info}
              title={t('Bot 资料与话题', 'Bot profile and topics')}
              onPress={() => {
                show(false)
                flow.open({ name: 'bot', hostId: h.key, id: botId })
              }}
            />
          )}
          {stage >= 2 && (
            <>
              <Section title={t('开发与文件', 'Workspace tools')} />
              <Row icon={Files} title={t('项目文件', 'Project files')} onPress={() => tools('files')} />
              <Row icon={FolderGit2} title={t('当前改动', 'Current changes')} onPress={() => tools('diff')} />
              <Row
                icon={Terminal}
                title={t('只读输出', 'Read-only output')}
                onPress={() => tools('output')}
              />
              {stage >= 3 && <WorkspaceTools host={h} id={id} open={tools} />}
            </>
          )}
          <Section title={t('会话操作', 'Actions')} />
          {!botId && !chat?.archived && h.status === 'online' && h.writable && !!mobile.setRuntime && (
            <Row
              icon={Cpu}
              title={t('切换代理与模型', 'Switch agent & model')}
              subtitle={join(
                agent,
                shortModelLabel(chat?.model),
                formatEffortLabel(chat?.reasoningEffort),
                chat?.runId ? t('运行中', 'Running') : undefined,
              )}
              onPress={() => {
                show(false)
                openRuntimePicker()
              }}
            />
          )}
          {!chat?.archived && h.status === 'online' && h.writable && !hasActiveRun && !!mobile.setPlanMode && (
            <Row
              icon={FileText}
              title={
                chat?.plan?.mode === 'plan'
                  ? t('切回执行模式', 'Switch to Act mode')
                  : t('开启规划模式', 'Switch to Plan mode')
              }
              subtitle={
                chat?.plan?.mode === 'plan'
                  ? t('当前先拟定方案供你审批，再开始修改', 'Drafts an execution plan for approval first')
                  : t('发送需求前先让代理拟定可审批的执行方案', 'Ask the agent to draft an execution plan before acting')
              }
              onPress={() => {
                if (!mobile.setPlanMode) return
                const nextMode = chat?.plan?.mode === 'plan' ? 'act' : 'plan'
                show(false)
                feedback('confirm')
                void mobile
                  .setPlanMode(h.key, id, nextMode)
                  .then(() =>
                    notice(
                      nextMode === 'plan'
                        ? t('已开启规划模式', 'Plan mode enabled')
                        : t('已切回执行模式', 'Act mode enabled'),
                    ),
                  )
                  .catch((err) => notice(problem(err, t)))
              }}
            />
          )}
          {!chat?.archived && h.status === 'online' && h.writable && !!mobile.goalControl && (
            <Row
              icon={Target}
              title={
                chat?.goal && chat.goal.status !== 'completed' && chat.goal.status !== 'cancelled'
                  ? t('编辑持久目标', 'Edit active goal')
                  : t('启动持久目标', 'Start persistent goal')
              }
              subtitle={
                chat?.goal?.objective ||
                t('设定终态目标与验收标准，代理持续迭代直至达成', 'Run autonomously against verified acceptance criteria')
              }
              onPress={() => {
                show(false)
                setGoalSetupOpen(true)
              }}
            />
          )}
          {showSubagentMenuItem && (
            <Row
              icon={Users}
              title={t('子代理协作', 'Subagents')}
              subtitle={
                unifiedSubagentCount > 0
                  ? t(`${unifiedSubagentCount} 个协作子代理`, `${unifiedSubagentCount} subagents`)
                  : t('查看、唤醒或向子代理发送消息', 'Inspect, message, or stop subagents')
              }
              onPress={() => {
                show(false)
                setSubagentHubInitialId(null)
                setSubagentHubOpen(true)
              }}
            />
          )}
          <ConversationLifecycleRows
            host={h}
            conversationId={id}
            title={title}
            pinned={Boolean(thread?.pinned)}
            archived={Boolean(chat?.archived ?? thread?.archived)}
            canPin={Boolean(chat?.projectId || chat?.setId || thread?.projectId || thread?.setId)}
            onRequestRename={() => setRenameOpen(true)}
            onDone={() => show(false)}
            onDeleted={() => flow.back()}
          />
          <Row
            icon={RefreshCw}
            title={t('刷新对话', 'Refresh conversation')}
            onPress={() => {
              show(false)
              void read()
            }}
          />
        </Sheet>
      )}
      {renameOpen && (
        <ConversationRenameSheet
          hostKey={h.key}
          conversationId={id}
          initialTitle={title}
          close={() => setRenameOpen(false)}
        />
      )}
      {goalSetupOpen && (
        <GoalSetupSheet
          hostKey={h.key}
          conversationId={id}
          initialObjective={
            chat?.goal && chat.goal.status !== 'completed' && chat.goal.status !== 'cancelled'
              ? chat.goal.objective
              : ''
          }
          isEdit={Boolean(chat?.goal && chat.goal.status !== 'completed' && chat.goal.status !== 'cancelled')}
          close={() => setGoalSetupOpen(false)}
        />
      )}
      {subagentHubOpen && (
        <SubagentHubSheet
          hostKey={h.key}
          conversationId={id}
          writable={h.writable}
          online={isOnline}
          hasActiveRun={hasActiveRun}
          delegations={chat?.subagents}
          initialNativeAgents={nativeRoster.length ? nativeRoster : undefined}
          initialSelectedId={subagentHubInitialId}
          onOpenConversation={(cid) => handleOpenConversation(cid)}
          onCancelDelegation={handleCancelDelegationFromHub}
          close={() => {
            setSubagentHubOpen(false)
            setSubagentHubInitialId(null)
          }}
        />
      )}
      {runtimeOpen && (
        <RuntimePickerSheet
          host={h}
          conversationId={id}
          projectId={chat?.projectId || thread?.projectId}
          currentAgentId={chat?.agentId}
          currentAgentName={agent}
          currentModel={chat?.model}
          currentProviderId={chat?.providerId}
          currentReasoning={chat?.reasoningEffort}
          runtimeLocked={chat?.runtimeLocked}
          running={Boolean(chat?.runId)}
          anchor={runtimeOpen.anchor}
          effortOnly={runtimeOpen.effortOnly}
          close={closeRuntime}
        />
      )}
      {memoryAttachment && (
        <Sheet title={memoryAttachment.name} close={() => setMemoryAttachment(null)}>
          <View style={[styles.pad, { gap: 12 }]}>
            <View style={[styles.row, { justifyContent: 'flex-end' }]}>
              <Button
                variant="secondary"
                icon={Copy}
                label={t('复制内容', 'Copy text')}
                onPress={() => {
                  Clipboard.setStringAsync(memoryAttachment.content)
                    .then(() => {
                      feedback('confirm')
                      notice(t('已复制内容', 'Content copied'))
                    })
                    .catch(() => notice(t('复制失败', 'Could not copy')))
                }}
              />
            </View>
            <SurfaceCard style={{ padding: 14 }}>
              <Txt selectable style={{ lineHeight: 21 }}>
                {memoryAttachment.content}
              </Txt>
            </SurfaceCard>
          </View>
        </Sheet>
      )}
      {previewFile && (
        <FilePreviewSheet
          host={h}
          conversationId={id}
          initialLink={previewFile}
          onClose={() => setPreviewFile(null)}
          onOpenInTools={({ filePath, folderPath }) =>
            flow.open({
              name: 'tools',
              hostId: h.key,
              id,
              initial: 'files',
              initialPath: filePath,
              initialFolder: folderPath,
            })
          }
        />
      )}
      {queueSheetOpen && (
        <FollowUpQueueSheet
          queueKey={queueKey}
          items={queuedItems}
          running={Boolean(chat?.runId)}
          waitingOnPrompt={pending.length > 0}
          canGuide={canGuide}
          onGuide={guideQueued}
          onEdit={editQueuedItem}
          onClose={() => setQueueSheetOpen(false)}
        />
      )}
      {actionMessage && (
        <MessageActionsSheet
          message={actionMessage}
          archived={Boolean(chat?.archived)}
          onCopy={(text) => {
            Clipboard.setStringAsync(text)
              .then(() => {
                feedback('confirm')
                notice(t('已复制全文', 'Copied full message'))
              })
              .catch(() => notice(t('复制失败', 'Could not copy')))
            setActionMessage(null)
          }}
          onSelectText={() => {
            const target = actionMessage
            setActionMessage(null)
            setTimeout(() => setSelectMessage(target), 60)
          }}
          onQuote={() => {
            const text = actionMessage.content
            setActionMessage(null)
            handleQuote(text)
          }}
          onReuseInComposer={
            actionMessage.role === 'user' && !chat?.archived && !!actionMessage.content.trim()
              ? () => {
                  const text = actionMessage.content
                  setActionMessage(null)
                  feedback('select')
                  replaceLiveDraft(h, id, text, true)
                }
              : undefined
          }
          onClose={() => setActionMessage(null)}
        />
      )}
      {selectMessage && (
        <MessageSelectQuoteSheet
          message={selectMessage}
          archived={Boolean(chat?.archived)}
          onCopy={(text) => {
            Clipboard.setStringAsync(text)
              .then(() => {
                feedback('confirm')
                notice(t('已复制内容', 'Copied selection'))
              })
              .catch(() => notice(t('复制失败', 'Could not copy')))
          }}
          onQuote={(passage) => {
            setSelectMessage(null)
            feedback('select')
            quoteIntoLiveDraft(h, id, passage)
          }}
          onClose={() => setSelectMessage(null)}
        />
      )}
    </>
  )
}

const QueuedFollowUpBar = memo(function QueuedFollowUpBar({
  items,
  running,
  waitingOnPrompt,
  interrupting,
  canGuide,
  onGuide,
  onEditFirst,
  onOpenQueue,
}: {
  items: readonly QueuedFollowUp[]
  running: boolean
  waitingOnPrompt: boolean
  interrupting: boolean
  canGuide: (item: QueuedFollowUp) => boolean
  onGuide: (id: string) => void
  onEditFirst: () => void
  onOpenQueue: () => void
}) {
  const { c, t, feedback, reduceMotion } = useKit()
  const pillSpring = useScalePress(reduceMotion, 0.98)
  const first = items.find((item) => item.host === 'uncertain' || item.host === 'paused') ??
    items.find(canGuide) ?? items[0]
  if (!first) return null
  const preview =
    first.text.replace(/\s+/g, ' ').trim() ||
    (first.uploads.length ? t(`${first.uploads.length} 个附件`, `${first.uploads.length} attachments`) : '')
  const countBadge = first.host === 'paused'
    ? t('已暂停', 'Paused')
    : first.host === 'uncertain'
      ? t('待核对', 'Review')
      : items.length > 1
        ? t(`排队 ${items.length}`, `${items.length} queued`)
        : first.offered?.mode === 'steer'
          ? t('引导', 'Guide')
          : t('排队', 'Queued')
  const subtitle = first.host === 'pending'
    ? t('正在发给电脑…', 'Sending to computer…')
    : first.host === 'restoring'
      ? t('正在恢复到输入框…', 'Restoring draft…')
    : first.host === 'submitted'
      ? t('电脑已收到，等待处理', 'Received by computer')
    : first.host === 'paused'
      ? t('未发送，点编辑恢复', 'Unsent · Edit to restore')
    : first.host === 'uncertain'
      ? preview
      : interrupting
        ? t('停止本轮后发送…', 'Stopping to send…')
        : waitingOnPrompt
          ? t('待上方确认后发送', 'Waiting for prompt')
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
              borderRadius: corners.field,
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
              ellipsizeMode="tail"
              style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: c.secondary }}
            >
              {subtitle}
            </Txt>
          </Pressable>
          {canGuide(first) && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('立即插入当前任务，不停止运行', 'Insert into the current turn without stopping it')}
              onPress={() => onGuide(first.id)}
              style={({ pressed }) => [
                styles.row,
                {
                  height: 28,
                  paddingHorizontal: 10,
                  gap: 4,
                  borderRadius: corners.pill,
                  borderCurve: 'continuous',
                  backgroundColor: pressed ? c.text : c.prominent,
                },
              ]}
            >
              <ArrowUp size={12} strokeWidth={2.4} color={c.onProminent} />
              <Txt kind="meta" style={{ fontSize: 11.5, fontWeight: '600', color: c.onProminent }}>
                {t('立即插入', 'Insert now')}
              </Txt>
            </Pressable>
          )}
          {items.length === 1 && editableFollowUp(first) && !interrupting && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={first.host ? t('恢复到输入框', 'Restore to composer') : t('撤回并编辑', 'Edit queued message')}
              onPress={onEditFirst}
              style={({ pressed }) => [
                styles.centered,
                {
                  width: 30,
                  height: 30,
                  borderRadius: corners.pill,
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

function FollowUpQueueSheet({
  queueKey,
  items,
  running,
  waitingOnPrompt,
  canGuide,
  onGuide,
  onEdit,
  onClose,
}: {
  queueKey: string
  items: readonly QueuedFollowUp[]
  running: boolean
  waitingOnPrompt: boolean
  canGuide: (item: QueuedFollowUp) => boolean
  onGuide: (id: string) => void
  onEdit: (id: string) => void
  onClose: () => void
}) {
  const { c, t, feedback } = useKit()
  return (
    <Sheet title={t('排队消息', 'Queued messages')} close={onClose}>
      <View style={[styles.pad, { gap: 10 }]}>
        <Txt kind="meta" style={{ color: c.muted }}>
          {items.some((entry) => entry.host === 'uncertain')
            ? t('尚未确认电脑已处理。请先核对对话，再移除副本或恢复到输入框。副本不会自动重发。', 'Check the conversation before restoring or removing a copy. It will not be sent again automatically.')
            : items.some((entry) => entry.host === 'paused')
              ? t('已暂停的消息不会自动发送。点编辑可恢复到输入框。', 'Paused messages will not send automatically. Tap Edit to restore them.')
              : waitingOnPrompt
                ? t('完成上方确认或提问后按顺序发送。', 'Queued messages wait for your response.')
                : running
                  ? t('本轮结束后按序发送。「立即插入」会引导当前任务继续执行。', 'Queued messages follow this turn. Insert now guides the active turn without stopping it.')
                  : t('按顺序发送待发消息。', 'Sending queued messages in order.')}
        </Txt>
        {items.map((entry, index) => {
          const preview =
            entry.text.trim() ||
            (entry.uploads.length ? t(`${entry.uploads.length} 个附件`, `${entry.uploads.length} attachments`) : '')
          return (
            <SurfaceCard key={entry.id} style={{ padding: 12, gap: 10 }}>
              <View style={[styles.row, { justifyContent: 'space-between' }]}>
                <Txt kind="meta" style={{ fontWeight: '600', color: c.accent }}>
                  {entry.host === 'pending' ? t('等待电脑回执', 'Awaiting receipt')
                    : entry.host === 'submitted' ? t('电脑已收到，等待处理', 'Received by computer')
                    : entry.host === 'restoring' ? t('正在恢复', 'Restoring')
                    : entry.host === 'paused' ? t('已暂停，点编辑恢复', 'Paused · Edit to restore')
                    : entry.host === 'uncertain' ? t('待核对', 'Review before sending')
                      : t(`第 ${index + 1} 条`, `Queued #${index + 1}`)}
                </Txt>
                <View style={[styles.row, { gap: 2 }]}>
                  {canGuide(entry) && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t(`立即插入第 ${index + 1} 条`, `Insert message ${index + 1} now`)}
                      hitSlop={6}
                      onPress={() => onGuide(entry.id)}
                      style={({ pressed }) => ({ paddingHorizontal: 9, paddingVertical: 8, opacity: pressed ? 0.5 : 1 })}
                    >
                      <Txt kind="meta" style={{ color: c.accent, fontWeight: '600' }}>{t('立即插入', 'Insert now')}</Txt>
                    </Pressable>
                  )}
                  {!entry.host && index > 0 && !items[index - 1]?.host && (
                    <IconButton
                      icon={ChevronUp}
                      size={15}
                      compact
                      color={c.muted}
                      label={t('上移', 'Move up')}
                      onPress={() => {
                        feedback('select')
                        moveQueuedFollowUp(queueKey, entry.id, 'up')
                      }}
                    />
                  )}
                  {!entry.host && index < items.length - 1 && !items[index + 1]?.host && (
                    <IconButton
                      icon={ChevronDown}
                      size={15}
                      compact
                      color={c.muted}
                      label={t('下移', 'Move down')}
                      onPress={() => {
                        feedback('select')
                        moveQueuedFollowUp(queueKey, entry.id, 'down')
                      }}
                    />
                  )}
                  {editableFollowUp(entry) && (
                    <>
                      <IconButton
                        icon={Pencil}
                        size={14}
                        compact
                        color={c.secondary}
                        label={entry.host ? t('恢复到输入框', 'Restore to composer') : t('撤回并编辑', 'Edit in composer')}
                        onPress={() => onEdit(entry.id)}
                      />
                      <IconButton
                        icon={X}
                        size={15}
                        compact
                        color={c.danger}
                        label={entry.host ? t('移除本地副本', 'Remove local copy') : t('移除', 'Remove')}
                        onPress={() => {
                          feedback('select')
                          removeQueuedFollowUp(queueKey, entry.id)
                        }}
                      />
                    </>
                  )}
                </View>
              </View>
              <Txt numberOfLines={4} style={{ fontSize: 14.5, lineHeight: 20 }}>
                {preview}
              </Txt>
            </SurfaceCard>
          )
        })}
      </View>
    </Sheet>
  )
}

function MessageActionsSheet({
  message,
  archived,
  onCopy,
  onSelectText,
  onQuote,
  onReuseInComposer,
  onClose,
}: {
  message: Message
  archived: boolean
  onCopy: (text: string) => void
  onSelectText: () => void
  onQuote: () => void
  onReuseInComposer?: () => void
  onClose: () => void
}) {
  const { t } = useKit()
  const hasText = Boolean(message.content.trim())
  const toPhone = usePhoneSwitch()
  return (
    <Sheet
      title={message.role === 'user' ? t('你的消息', 'Your message') : t('回复操作', 'Reply actions')}
      close={onClose}
    >
      {hasText && (
        <Row
          icon={Copy}
          title={t('复制全文', 'Copy full message')}
          onPress={() => onCopy(message.content)}
        />
      )}
      {hasText && (
        <Row
          icon={ScanText}
          title={t('自由选词与分段复制', 'Select text or pick passage')}
          subtitle={t('支持跨段落原生拖选文字，或按段落/代码块一键引用', 'Drag handles to select any phrase, or tap a passage')}
          onPress={onSelectText}
        />
      )}
      {hasText && toPhone && (
        <Row
          icon={Smartphone}
          title={t('带回手机', 'Continue on phone')}
          subtitle={t('在本机对话中核对内容，确认后再发送', 'Review the text on this phone before sending')}
          onPress={() => {
            onClose()
            toPhone(message.content)
          }}
        />
      )}
      {hasText && !archived && (
        <Row
          icon={MessageSquareQuote}
          title={t('引用追问', 'Quote into composer')}
          onPress={onQuote}
        />
      )}
      {onReuseInComposer && (
        <Row
          icon={RotateCcw}
          title={t('重新填入输入框', 'Put back into composer')}
          onPress={onReuseInComposer}
        />
      )}
    </Sheet>
  )
}

function WorkspaceTools({
  host,
  id,
  open,
}: {
  host: Host
  id: string
  open: (mode: 'terminal' | 'preview') => void
}) {
  const { t } = useKit()
  const permitted = host.status === 'online' && host.full && host.writable
  const state = useLoad(
    () => workspaceAccess(mobile.development, host.key, id),
    [host.key, id, host.chats[id]?.cwd, permitted],
    permitted,
  )
  if (permitted && (state.busy || state.failure)) return <Loading state={state} />
  const terminal = canUseDock('terminal', state.data?.cap ?? {}, stage, permitted)
  const preview = canUseDock('preview', state.data?.cap ?? {}, stage, permitted)
  if (!terminal && !preview)
    return (
      <Txt kind="meta" style={{ paddingHorizontal: 20, paddingVertical: 8 }}>
        {host.status === 'online'
          ? t('电脑未授权交互终端或开发预览。', 'This computer has not granted terminal or preview access.')
          : t('重新连接后可检查更多开发工具。', 'Reconnect to check for more development tools.')}
      </Txt>
    )
  return (
    <>
      {terminal && <Row icon={Terminal} title={t('交互终端', 'Terminal')} onPress={() => open('terminal')} />}
      {preview && (
        <Row icon={Globe} title={t('开发预览', 'Project preview')} onPress={() => open('preview')} />
      )}
    </>
  )
}
