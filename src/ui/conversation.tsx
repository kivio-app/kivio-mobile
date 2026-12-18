import { routesOf } from '../core/devices'
import { errorCode } from '../core/decode'
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import {
  AccessibilityInfo,
  Alert,
  Animated,
  FlatList,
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
import * as Clipboard from 'expo-clipboard'
import {
  Archive,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Cpu,
  Ellipsis,
  FileDiff,
  FileText,
  Files,
  Folder,
  FolderGit2,
  GitFork,
  Globe,
  Info,
  ListPlus,
  MessageCircle,
  MessageSquareQuote,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  RotateCcw,
  ScanText,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react-native'
import { BotGlyph as BotIcon } from './glyphs'
import {
  mobile,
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
  Header,
  HeaderActionPill,
  IconButton,
  ProjectBadge,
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
  freshness,
  join,
  problem,
  source,
  stamp,
  useAction,
  useFlow,
  useLoad,
  type Page,
} from './flow'
import { relevantQuestions } from './routes'
import { useTimeline } from './timelineView'
import { botTurn } from './botTurn'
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
import { Reply, ReplyFileHandlerContext, ReplyImageContext } from './reply'
import { FilePreviewSheet } from './filePreviewSheet'
import { ArtifactStrip, AttachmentImageTile, InlineHtmlRenderCard, isImageName } from './richMedia'
import { CompactionDivider, ContextUsageCard, RuntimePickerSheet, WorkProgressStrip } from './conversationWorkState'
import { ChatEmptyCanvas, JumpToLatestOverlay, MissedAnchorBanner, QueuedFollowUpBar } from './conversationChrome'
import {
  CopyFeedbackButton,
  DeliverableDiffCard,
  InlineDeliveryIssue,
  SubagentNoticeRow,
  TurnFold,
  subagentCardStyles,
  subagentStatusVisual,
} from './conversationBlocks'
import {
  FollowUpQueueSheet,
  ForkConversationSheet,
  MessageActionsSheet,
  MessageSelectQuoteSheet,
  RenameConversationSheet,
  WorkspaceTools,
} from './conversationSheets'
import type { FileLink } from './markdown'
import { Question } from './interaction'
import {
  formKey,
  messageGap,
  requestKey,
  requestSelection,
  shortModelLabel,
  shouldShowTimestampDivider,
} from './conversationLayout'
import { Composer, ComposerPopoverContext } from './composer'
import { segmentUserMessageTokens } from './composerTokens'
import { draftText, flushLiveDraft, quoteIntoLiveDraft, replaceLiveDraft } from './draft'
import { shouldUpdateViewportState } from './keyboardMath'
import { useKeyboardOpen } from './keyboardView'
import { composeState } from './composition'
import {
  beginLocalSend,
  createClientMessageId,
  endLocalSend,
  extractDeliveryIssues,
  getLocalOutbox,
  localOutboxScope,
  partitionTimelineSubagents,
  projectOptimisticTimeline,
  settleLocalSend,
  subscribeLocalOutbox,
  type MessageDeliveryIssue,
} from './optimisticTimeline'
import {
  enqueueFollowUp,
  extractQuotablePassages,
  followUpScope,
  getQueuedFollowUps,
  moveQueuedFollowUp,
  removeQueuedFollowUp,
  requeueFrontFollowUp,
  subscribeFollowUpQueue,
  type ActiveTurnSendMode,
  type QueuedFollowUp,
} from './followUpQueue'
import { BotFace, resolveBotColor } from './home'
import {
  StreamPacer,
  deriveTurnActivity,
  isToolActive,
  shouldLoadOlderHistory,
  type TurnActivity,
} from './streamMotion'
import {
  ChatSkeleton,
  FirstTokenHandoff,
  LiveTurnIndicator,
  OlderHistorySkeleton,
  StreamEntryMotion,
  ThinkingOrb,
  TopSyncBar,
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


const bubbleBase = {
  borderRadius: 20,
  borderCurve: 'continuous',
  paddingHorizontal: 14,
  paddingVertical: 10,
} as const

const bubbleUnwrapped = {
  ...bubbleBase,
  alignSelf: 'flex-end',
  maxWidth: '84%',
} as const

const LiveTurnActivityContext = createContext<TurnActivity | undefined>(undefined)

function StreamingTurnIndicators({
  since,
  botInk,
  waitingForFirstToken,
  waitingAfterTools,
  hasReasoning,
}: {
  since: number
  botInk?: string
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
    />
  )
}

/**
 * Smoothly paces live streaming assistant deltas using StreamPacer while
 * keeping historical (non-streaming) messages completely zero-overhead.
 */
function usePacedText(content: string, streaming: boolean): string {
  const active = useMotionActive(streaming)
  const pacerRef = useRef<StreamPacer | null>(null)
  const targetRef = useRef(content)
  targetRef.current = content
  const [shown, setShown] = useState(content)
  const shownRef = useRef(shown)
  shownRef.current = shown
  const rafIdRef = useRef(0)
  const lastTickRef = useRef(0)
  const lastEmitRef = useRef(0)

  const stopLoop = useCallback(() => {
    if (rafIdRef.current) {
      cancelAnimationFrame(rafIdRef.current)
      rafIdRef.current = 0
    }
  }, [])

  // Stop & flush whenever streaming finishes, motion pauses, or component unmounts.
  useEffect(() => {
    if (!streaming || !active) {
      stopLoop()
      pacerRef.current?.flush(targetRef.current)
      pacerRef.current = null
      if (shownRef.current !== targetRef.current) {
        shownRef.current = targetRef.current
        setShown(targetRef.current)
      }
    }
    return stopLoop
  }, [streaming, active, stopLoop])

  // Drive pacing on incoming deltas without cancelling an already-running rAF loop.
  useEffect(() => {
    if (!streaming || !active) return
    if (!pacerRef.current) {
      // If opening a thread already mid-stream, start from the already-present buffer
      // so we only pace newly arriving chunks instead of replaying old text.
      pacerRef.current = new StreamPacer(content.length)
      if (shownRef.current !== content) {
        shownRef.current = content
        setShown(content)
      }
      return
    }
    if (content.length < shownRef.current.length) {
      stopLoop()
      const snapped = pacerRef.current.flush(content)
      shownRef.current = snapped
      setShown(snapped)
      return
    }
    if (pacerRef.current.caughtUp(content)) {
      if (shownRef.current !== content) {
        shownRef.current = content
        setShown(content)
      }
      return
    }
    if (rafIdRef.current !== 0) return

    lastTickRef.current = Date.now()
    lastEmitRef.current = 0
    const step = () => {
      rafIdRef.current = 0
      const pacer = pacerRef.current
      if (!pacer) return
      const now = Date.now()
      const target = targetRef.current
      if (now - lastEmitRef.current >= 30 || pacer.caughtUp(target)) {
        const dt = Math.max(0.008, (now - lastTickRef.current) / 1000)
        lastTickRef.current = now
        lastEmitRef.current = now
        const next = pacer.advance(target, dt)
        if (shownRef.current !== next) {
          shownRef.current = next
          setShown(next)
        }
      }
      if (!pacer.caughtUp(targetRef.current)) {
        rafIdRef.current = requestAnimationFrame(step)
      }
    }
    rafIdRef.current = requestAnimationFrame(step)
  }, [content, streaming, active, stopLoop])

  return streaming && active ? shown : content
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
const EMPTY_HTML_RENDERS: HtmlRenderRef[] = []
const EMPTY_ARTIFACTS: Artifact[] = []
const EMPTY_COMPACTIONS_MAP: ReadonlyMap<string, CompactionMarker> = new Map()
const MAINTAIN_VISIBLE_POSITION = { minIndexForVisible: 0 } as const

const chatStyles = StyleSheet.create({
  bubbleBodyBase: { gap: 8 },
  wideBubbleMax: { maxWidth: 540 },
  delegationList: { gap: 8 },
  botHeader: { gap: 7, paddingBottom: 6 },
  botHeaderName: { fontWeight: '600' },
  timestampDivider: { alignItems: 'center', paddingTop: 18, paddingBottom: 10 },
  timestampDividerFirst: { alignItems: 'center', paddingTop: 6, paddingBottom: 10 },
  timestampDividerText: { fontSize: 11.5, lineHeight: 15, fontVariant: ['tabular-nums'], opacity: 0.78 },
  assistantFooter: { gap: 2, paddingTop: 4, minHeight: 28 },
  userPressable: { alignSelf: 'flex-end', maxWidth: '84%' },
  userPressablePressed: { opacity: 0.9 },
  rowHighlighted: {
    marginHorizontal: 8,
    paddingHorizontal: 8,
    paddingBottom: 8,
    borderRadius: 16,
    borderCurve: 'continuous',
  },
  rowPlain: {
    paddingHorizontal: 16,
  },
  rowUserPlain: {
    paddingHorizontal: 16,
  },
  rowUserHighlighted: {
    marginHorizontal: 8,
    paddingHorizontal: 8,
    paddingBottom: 8,
    borderRadius: 16,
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

const MessageRow = memo(function MessageRow({
  m,
  highlight,
  hostId,
  hostLabel,
  id,
  online,
  writable,
  bot,
  botInk,
  isBot,
  wideBubble,
  deliveryIssue,
  delegations,
  compaction,
  showProgress,
  isLatestSettledAssistant,
  showTimestamp,
  isFirstChronological,
  gap,
  animateEntry,
  onOpenTools,
  onOpenFile,
  onOpenConversation,
  onOpenMemoryAttachment,
  onSendPrompt,
  onQuote,
  onSelectText,
  onOpenActions,
}: {
  m: Message
  highlight: boolean
  hostId: string
  hostLabel: string
  id: string
  online: boolean
  writable: boolean
  bot?: Bot
  botInk?: string
  isBot: boolean
  wideBubble: boolean
  deliveryIssue?: MessageDeliveryIssue
  delegations?: readonly Subagent[]
  compaction?: CompactionMarker
  showProgress: boolean
  isLatestSettledAssistant: boolean
  showTimestamp: boolean
  isFirstChronological: boolean
  gap: number
  animateEntry: boolean
  onOpenTools: (initial: 'files' | 'diff', diffId?: string) => void
  onOpenFile: (link: FileLink) => void
  onOpenConversation?: (conversationId: string) => void
  onOpenMemoryAttachment?: (att: { name: string; content: string }) => void
  onSendPrompt?: (prompt: string) => void
  onQuote?: (content: string) => void
  onSelectText?: (message: Message) => void
  onOpenActions?: (message: Message) => void
}) {
  const { c, dark, t, feedback, reduceMotion } = useKit()
  const [expanded, expand] = useState(false)
  const [actionsRevealed, setActionsRevealed] = useState(false)
  const userToggledRef = useRef(false)
  const wasStreamingRef = useRef(!!m.streaming)
  const hadWaitingPhaseRef = useRef(Boolean(m.role !== 'user' && m.streaming && !m.content))
  const activeTools = useMemo(() => {
    if (!m.tools?.length) return EMPTY_TOOLS
    const out = m.tools.filter(isToolActive)
    return out.length ? out : EMPTY_TOOLS
  }, [m.tools])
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
  const allArtifacts = useMemo(() => {
    if (!m.artifacts?.length && !m.tools?.length) return EMPTY_ARTIFACTS
    let seen: Set<string> | undefined
    let out: Artifact[] | undefined
    const push = (list?: Artifact[]) => {
      if (!list?.length) return
      for (const a of list) {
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
  }, [m.artifacts, m.tools])
  const user = m.role === 'user'
  const event = useMemo(
    () => (user && (isBot || m.content.includes('<external_message')) ? botTurn(m.content, t) : undefined),
    [m.content, isBot, user, t],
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
  const toggleEvent = useCallback(() => expand((v) => !v), [])
  const openDiff = useCallback(() => onOpenTools('diff', m.diffId), [onOpenTools, m.diffId])
  const handleQuoteMsg = useCallback(() => onQuote?.(m.content), [onQuote, m.content])
  const handleSelectMsg = useCallback(() => {
    feedback('select')
    onSelectText?.(m)
  }, [feedback, onSelectText, m])
  const handleLongPressUser = useCallback(() => {
    feedback('confirm')
    onOpenActions?.(m)
  }, [feedback, onOpenActions, m])
  const toggleOlderActions = useCallback(() => {
    feedback('select')
    setActionsRevealed((v) => !v)
  }, [feedback])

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
        <View
          style={{
            marginHorizontal: highlight ? 8 : 0,
            paddingHorizontal: highlight ? 8 : 16,
            paddingTop: timestampLabel ? 0 : gap,
            paddingBottom: highlight ? 8 : 0,
            gap: 6,
            borderRadius: highlight ? 16 : 0,
            borderCurve: 'continuous',
            backgroundColor: highlight ? c.soft : undefined,
          }}
        >
          <TurnFold
            icon={BotIcon}
            title={event.title}
            expanded={expanded}
            toggle={toggleEvent}
          />
          {!!event.body && !expanded && <Txt selectable>{event.body}</Txt>}
          {expanded && (
            <RevealMotion animate reduce={reduceMotion} offset={-4} duration={135}>
              <Txt kind="meta" selectable>
                {m.content}
              </Txt>
            </RevealMotion>
          )}
          {deliveryIssue && (
            <InlineDeliveryIssue hostKey={hostId} writable={writable} issue={deliveryIssue} />
          )}
        </View>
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
        compaction={compaction}
      />
    )

  const totalTools = m.tools?.length ?? 0
  const hasReasoning = Boolean(!user && m.reasoning?.trim())
  const hasDelegations = Boolean(!user && delegations?.length)
  const hasActiveDelegation = Boolean(delegations?.some((d) => d.cancellable))
  const hasWorkLogLive =
    !user && !!m.streaming && ((hasReasoning && !m.content && activeTools.length === 0) || activeTools.length > 0)
  const waitingForFirstToken = !user && !!m.streaming && !m.content && totalTools === 0 && !hasDelegations
  const waitingAfterTools =
    !user &&
    !!m.streaming &&
    !m.content &&
    !hasReasoning &&
    (totalTools > 0 || hasDelegations) &&
    activeTools.length === 0 &&
    !hasActiveDelegation
  const userWrapped = user && Boolean(onOpenActions)
  const userBubbleBorder = dark ? 'rgba(255,255,255,0.08)' : 'rgba(28,28,30,0.06)'
  const canToggleOlderActions = !user && !m.streaming && !isLatestSettledAssistant && Boolean(m.content)
  const showAssistantActionBar =
    !user && !m.streaming && Boolean(m.content) && (isLatestSettledAssistant || actionsRevealed)
  const showFallbackRunStatus =
    !user && !!m.streaming && showProgress && !m.content && !hasWorkLogLive && !waitingForFirstToken && !waitingAfterTools

  const bubbleBody = (
    <View
      style={[
        chatStyles.bubbleBodyBase,
        user && (userWrapped ? bubbleBase : bubbleUnwrapped),
        user && !userWrapped && wideBubble && chatStyles.wideBubbleMax,
        user && {
          backgroundColor: highlight ? c.softDeep : c.bubble,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: userBubbleBorder,
        },
      ]}
    >
      {(hasReasoning || totalTools > 0) && (
        <TurnWorkLog
          reasoning={user ? undefined : m.reasoning}
          tools={m.tools}
          streaming={!!m.streaming}
          hasReplyBody={Boolean(m.content)}
          createdAt={m.createdAt}
          color={botInk ?? c.accent}
          expanded={expanded}
          onToggle={toggleTools}
        />
      )}
      {hasDelegations && delegations && (
        <View style={chatStyles.delegationList}>
          {delegations.map((x) => (
            <Delegation
              key={`${x.id}:${x.currentTaskId ?? ''}`}
              hostKey={hostId}
              hostLabel={hostLabel}
              writable={writable}
              id={id}
              agent={x}
              inline
            />
          ))}
        </View>
      )}
      {!user && !!m.streaming && (waitingForFirstToken || waitingAfterTools) && (
        <StreamingTurnIndicators
          since={m.createdAt}
          botInk={botInk}
          waitingForFirstToken={waitingForFirstToken}
          waitingAfterTools={waitingAfterTools}
          hasReasoning={hasReasoning}
        />
      )}
      {!!displayUserContent &&
        (user ? (
          <UserMessageBody
            content={displayUserContent}
            selectable={!onOpenActions}
            onOpenFile={stage >= 2 ? onOpenFile : undefined}
            onOpenConversation={onOpenConversation}
          />
        ) : (
          <FirstTokenHandoff animate={hadWaitingPhaseRef.current}>
            <PacedReply content={m.content} streaming={!!m.streaming} />
          </FirstTokenHandoff>
        ))}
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
      {m.error && (
        <Txt selectable style={{ color: c.danger }}>
          {m.error}
        </Txt>
      )}
      {stage >= 2 && !!m.diffId && <DeliverableDiffCard onPress={openDiff} />}
    </View>
  )

  const assistantActionsRow = (
    <View style={[styles.row, chatStyles.assistantFooter]}>
      <CopyFeedbackButton text={m.content} label={t('复制回复', 'Copy response')} />
      {!!onQuote && (
        <IconButton
          icon={MessageSquareQuote}
          size={14}
          compact
          color={c.muted}
          label={t('引用追问', 'Quote to input')}
          onPress={handleQuoteMsg}
        />
      )}
      {!!onSelectText && (
        <IconButton
          icon={ScanText}
          size={14}
          compact
          color={c.muted}
          label={t('自由选词与分段引用', 'Select text or quote passage')}
          onPress={handleSelectMsg}
        />
      )}
    </View>
  )

  return (
    <StreamEntryMotion animate={animateEntry} fromUser={user}>
      {timestampDivider}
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
        {/* Naked Momo colleague marker on Bot assistant replies */}
        {!user && bot && gap >= 16 && (
          <View style={[styles.row, chatStyles.botHeader]}>
            <BotFace bot={bot} size={22} />
            <Txt kind="meta" style={[chatStyles.botHeaderName, { color: c.secondary }]}>
              {bot.name}
            </Txt>
          </View>
        )}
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
        ) : canToggleOlderActions ? (
          <Pressable accessible={false} onPress={toggleOlderActions}>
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
        {showAssistantActionBar &&
          (isLatestSettledAssistant ? (
            assistantActionsRow
          ) : (
            <RevealMotion animate reduce={reduceMotion} offset={-3} duration={120}>
              {assistantActionsRow}
            </RevealMotion>
          ))}
      </View>
      {compaction && <CompactionDivider marker={compaction} />}
    </StreamEntryMotion>
  )
})

const UserMessageBody = memo(function UserMessageBody({
  content,
  selectable = true,
  onOpenFile,
  onOpenConversation,
}: {
  content: string
  selectable?: boolean
  onOpenFile?: (link: FileLink) => void
  onOpenConversation?: (conversationId: string) => void
}) {
  const { c, dark, feedback } = useKit()
  const segments = useMemo(() => segmentUserMessageTokens(content), [content])
  if (segments.length === 1 && segments[0]?.kind === 'text') {
    return <Txt selectable={selectable}>{content}</Txt>
  }
  const mentionBg = dark ? 'rgba(133, 173, 255, 0.16)' : 'rgba(36, 87, 214, 0.10)'
  const cmdBg = dark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(28, 28, 30, 0.07)'
  return (
    <Txt selectable={selectable}>
      {segments.map((seg, idx) => {
        if (seg.kind === 'text') return seg.text
        if (seg.kind === 'mention') {
          const convId = seg.conversationId
          const filePath = seg.filePath
          const onTap =
            convId && onOpenConversation
              ? () => {
                  feedback('select')
                  onOpenConversation(convId)
                }
              : filePath && onOpenFile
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
          return (
            <Txt
              key={idx}
              kind="mono"
              onPress={onTap}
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
            borderRadius: 999,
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
  const triggerStop = useCallback(() => {
    if (!runId || !canStop) return
    feedback('select')
    mark(runId)
    void run(
      async () => {
        const warning = await mobile.stopRun(h.key, id, runId)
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
            stop: showStop ? stop : undefined,
          }
        : { activity },
    [runId, activity, stopping, canStop, triggerStop, showStop, stop],
  )
}

const Delegation = memo(function Delegation({
  hostKey,
  hostLabel,
  writable,
  id,
  agent: x,
  inline = false,
}: {
  hostKey: string
  hostLabel: string
  writable: boolean
  id: string
  agent: Subagent
  inline?: boolean
}) {
  const { open } = useFlow()
  const { c, dark, t, zh, feedback, reduceMotion } = useKit()
  const { busy, run } = useAction()
  const [expanded, setExpanded] = useState(false)
  const task = x.currentTaskId
  const normalizedStatus = normalizeSubagentStatus(x.status)
  const isActive =
    Boolean(x.cancellable) ||
    Boolean(x.waitingForInput) ||
    normalizedStatus === 'running'
  const effectiveStatus: SubagentTaskStatus = isActive ? 'running' : normalizedStatus
  const st = subagentStatusVisual(effectiveStatus, c, dark, Boolean(x.waitingForInput))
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
  const metaLine = join(x.runtime, shortModelLabel(x.model))
  const canOpenThread = Boolean(x.threadId && x.threadId !== id)
  const canExpand = Boolean(previewText || hasError)
  const canCancel = Boolean(stage >= 2 && writable && x.cancellable && task)
  const copyPayload = x.result || x.error || x.activity || ''

  const statusLabel = x.waitingForInput
    ? t('需要回答', 'Needs input')
    : x.status === 'queued'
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
    if (canExpand) {
      feedback('select')
      setExpanded((v) => !v)
    } else if (canOpenThread) {
      openChildThread()
    }
  }, [canExpand, canOpenThread, feedback, openChildThread])

  const headerInteractive = canExpand || canOpenThread
  const headerPress = usePress(handleHeaderPress)

  const confirm = useCallback(() => {
    if (!task) return
    feedback('select')
    Alert.alert(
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
            borderColor: st.isFailed ? c.dangerSoft : c.border,
          },
        ]}
      >
        <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
          <Pressable
            accessibilityRole={headerInteractive ? 'button' : 'text'}
            accessibilityState={canExpand ? { expanded } : undefined}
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
                <Txt kind="label" numberOfLines={1} style={[subagentCardStyles.title, { color: c.text }]}>
                  {x.name}
                </Txt>
                <View style={[subagentCardStyles.badge, { backgroundColor: st.badgeBg }]}>
                  <Txt kind="meta" style={[subagentCardStyles.badgeText, { color: st.color }]}>
                    {statusLabel}
                  </Txt>
                </View>
              </View>
              {!!metaLine && (
                <Txt kind="meta" numberOfLines={1} style={{ fontSize: 11.5, lineHeight: 15, color: c.muted }}>
                  {metaLine}
                </Txt>
              )}
              {!expanded && !!previewText && (
                <Txt
                  kind="meta"
                  numberOfLines={2}
                  style={[subagentCardStyles.preview, { color: hasError && !x.result ? c.danger : c.secondary }]}
                >
                  {previewText}
                </Txt>
              )}
            </View>
            <View style={subagentCardStyles.trailing}>
              {!!durationLabel && (
                <Txt kind="meta" style={[subagentCardStyles.duration, { color: c.muted }]}>
                  {durationLabel}
                </Txt>
              )}
              {canExpand ? (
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

function stabilizeCompactions(
  prev: ReadonlyMap<string, CompactionMarker>,
  compactions?: CompactionMarker[],
): ReadonlyMap<string, CompactionMarker> {
  if (!compactions?.length) return EMPTY_COMPACTIONS_MAP
  const map = new Map<string, CompactionMarker>()
  for (const marker of compactions) {
    if (marker.afterMessageId) map.set(marker.afterMessageId, marker)
  }
  if (map.size === 0) return EMPTY_COMPACTIONS_MAP
  if (prev.size === map.size) {
    let same = true
    for (const [k, v] of map) {
      if (prev.get(k) !== v) {
        same = false
        break
      }
    }
    if (same) return prev
  }
  return map
}


export function Conversation({ host: h, page }: { host: Host; page: ChatPage }) {
  const { t, c, dark, feedback, reduceMotion, notice } = useKit()
  const flow = useFlow()
  const { width, height, fontScale } = useWindowDimensions()
  const { detailWidth } = useLayoutMetrics()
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
  const [runtimeOpen, setRuntimeOpen] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)
  const [forkAnchorId, setForkAnchorId] = useState<string | null>(null)
  const [queueSheetOpen, setQueueSheetOpen] = useState(false)
  const [actionMessage, setActionMessage] = useState<Message | null>(null)
  const [selectMessage, setSelectMessage] = useState<Message | null>(null)
  const [interruptingQueue, setInterruptingQueue] = useState(false)
  const convAction = useAction()
  const id = page.conversationId
  const rawChat = h.chats[id]
  const chat = useOptimisticChatRuntime(h, id, rawChat)
  const composerHost = useMemo(
    () => (chat && chat !== rawChat ? { ...h, chats: { ...h.chats, [id]: chat } } : h),
    [h, id, chat, rawChat],
  )
  const thread = useMemo(() => h.threads.find((x) => x.id === id), [h.threads, id])
  const botId = chat?.botId || thread?.botId
  const bot = useMemo(() => (botId ? h.bots.find((b) => b.id === botId) : undefined), [h.bots, botId])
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
    })
    const stable = stabilizeSubagentPlacement(prevSubagentsRef.current, raw)
    prevSubagentsRef.current = stable
    return stable
  }, [chat?.subagents, messages, chat?.runId])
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
      const n = current?.notices.find(
        (n) =>
          n.id === page.notificationId &&
          n.conversationId === id &&
          n.runId === page.runId &&
          n.interactionId === page.interactionId &&
          n.messageId === page.messageId,
      )
      if (n && !n.read && current?.writable) void mobile.markRead(h.key, n.id).catch(() => {})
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
      if (h.status === 'online') void read()
      else {
        fail('')
        load(false)
      }
      return () => {
        ++readSeq.current
      }
    }, [read, h.status]),
  )
  const title = bot?.name || chat?.title || thread?.title || t('对话', 'Conversation')
  const owner = bot ? chat?.title : thread && source(h, thread)
  const agent = chat?.agent || thread?.agent
  const runtimeLabel = shortModelLabel(chat?.model, bot ? bot.agent || agent : agent)
  const showSyncBar = useDelayedFlag(loading && !!chat, 900)
  const showOfflineMeta = useDelayedFlag(h.status === 'offline' || h.status === 'connecting', 2000)
  const needsHostAction =
    h.status === 'login' || h.status === 'approval' || h.status === 'mismatch' || h.status === 'upgrade'
  const stale =
    h.status === 'online'
      ? undefined
      : needsHostAction || showOfflineMeta
        ? freshness(h, t)
        : undefined
  const narrowHeading = width < 360 || fontScale > 1.25
  const workspaceLabel = owner && owner !== title ? owner : h.label
  const sub = stale
    ? join(workspaceLabel, stale)
    : join(
        workspaceLabel,
        runtimeLabel && runtimeLabel !== workspaceLabel && runtimeLabel !== title ? runtimeLabel : undefined,
      )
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
  const prevCompactionsRef = useRef<ReadonlyMap<string, CompactionMarker>>(EMPTY_COMPACTIONS_MAP)
  const compactionByMessageId = useMemo(() => {
    const next = stabilizeCompactions(prevCompactionsRef.current, chat?.compactions)
    prevCompactionsRef.current = next
    return next
  }, [chat?.compactions])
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
  const queueKey = useMemo(() => followUpScope(h.key, h.environmentId, id), [h.key, h.environmentId, id])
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

  const interruptForQueue = useCallback(() => {
    const cur = turnRef.current
    if (!runIdRef.current || !cur.canStop || cur.stopping) return
    feedback('confirm')
    setInterruptingQueue(true)
    cur.triggerStop?.()
  }, [feedback])

  const handleQueueFollowUp = useCallback(
    (
      queued: { text: string; uploads: Host['uploads'][string]; skillId?: string; skillName?: string },
      mode: ActiveTurnSendMode,
    ) => {
      enqueueFollowUp(queueKey, queued)
      const cur = turnRef.current
      if (mode === 'interrupt' && runIdRef.current && cur.canStop && !cur.stopping) {
        setInterruptingQueue(true)
        cur.triggerStop?.()
      }
    },
    [queueKey],
  )

  const editQueuedItem = useCallback(
    (itemId: string) => {
      const removed = removeQueuedFollowUp(queueKey, itemId)
      if (!removed) return
      feedback('select')
      const currentHost = hostRef.current
      const existingText = draftText(currentHost, id)
      const restored = existingText.trim()
        ? `${removed.text.trimEnd()}\n\n${existingText.trimStart()}`
        : removed.text
      replaceLiveDraft(currentHost, id, restored, true)
      if (removed.uploads.length && !(currentHost.uploads[id]?.length)) {
        void mobile.draftUploads(currentHost.key, id, removed.uploads, currentHost.uploads[id] ?? null).catch(() => {})
      }
      setQueueSheetOpen(false)
    },
    [queueKey, id, feedback],
  )

  useEffect(() => {
    const head = queuedItems[0]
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
          requeueFrontFollowUp(queueKey, popped)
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

  const rowLayoutByIdRef = useRef(
    new Map<string, { gap: number; showTimestamp: boolean; isFirstChronological: boolean }>(),
  )
  useMemo(() => {
    const map = new Map<string, { gap: number; showTimestamp: boolean; isFirstChronological: boolean }>()
    for (let i = 0; i < messages.length; i++) {
      const cur = messages[i]!
      const older = messages[i + 1]
      const isFirstChronological = !older && !hasMore
      const showTimestamp = older
        ? shouldShowTimestampDivider(cur.createdAt, older.createdAt)
        : !hasMore && shouldShowTimestampDivider(cur.createdAt, undefined)
      map.set(cur.id, {
        gap: messageGap(cur.role, older?.role),
        showTimestamp,
        isFirstChronological,
      })
    }
    rowLayoutByIdRef.current = map
  }, [messages, hasMore])

  const canSwitchRuntime =
    !botId && !chat?.archived && isOnline && h.writable && Boolean(mobile.setRuntime)
  const openRuntimePicker = useCallback(() => {
    Keyboard.dismiss()
    setRuntimeOpen(true)
  }, [])
  const handleOpenMentionedConversation = useCallback(
    (targetId: string) => {
      if (!targetId || targetId === id) return
      flow.open({ name: 'chat', hostId: h.key, conversationId: targetId })
    },
    [flow, h.key, id],
  )
  const canMutateConversation = isOnline && h.writable && !chat?.archived
  const canForkConversation = Boolean(canMutateConversation && !botId && mobile.forkConversation)
  const canForkWorktree = Boolean(
    canForkConversation &&
      h.full &&
      (chat?.projectId || thread?.projectId) &&
      !chat?.setId &&
      !thread?.setId,
  )
  const latestForkableMessageId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i]
      if (msg && !msg.streaming && !msg.id.startsWith('local:')) return msg.id
    }
    return undefined
  }, [messages])
  const handleRenameConversation = useCallback(
    (nextTitle: string) => {
      void convAction
        .run(async () => {
          await mobile.updateConversation?.(h.key, id, { title: nextTitle })
          feedback('confirm')
          notice(t('已重命名对话', 'Conversation renamed'))
          setRenameOpen(false)
        })
        .catch((e) => notice(problem(e, t)))
    },
    [convAction, h.key, id, feedback, notice, t],
  )
  const handleTogglePin = useCallback(() => {
    const nextPinned = !thread?.pinned
    show(false)
    void convAction
      .run(async () => {
        await mobile.updateConversation?.(h.key, id, { pinned: nextPinned })
        feedback('confirm')
        notice(nextPinned ? t('已置顶对话', 'Conversation pinned') : t('已取消置顶', 'Unpinned'))
      })
      .catch((e) => notice(problem(e, t)))
  }, [convAction, thread?.pinned, h.key, id, feedback, notice, t])
  const handleArchiveConversation = useCallback(() => {
    show(false)
    void convAction
      .run(async () => {
        await mobile.updateConversation?.(h.key, id, { archived: true })
        feedback('confirm')
        notice(t('已归档对话', 'Conversation archived'))
        flow.back()
      })
      .catch((e) => notice(problem(e, t)))
  }, [convAction, h.key, id, feedback, notice, t, flow])
  const handleDeleteConversation = useCallback(() => {
    show(false)
    Alert.alert(
      t('删除对话？', 'Delete conversation?'),
      t(
        '将从电脑端永久删除该对话及消息记录，不可撤销。',
        'Permanently delete this conversation from your computer. This cannot be undone.',
      ),
      [
        { text: t('取消', 'Cancel'), style: 'cancel' },
        {
          text: t('删除', 'Delete'),
          style: 'destructive',
          onPress: () =>
            void convAction
              .run(async () => {
                await mobile.deleteConversation?.(h.key, id)
                feedback('confirm')
                notice(t('已删除对话', 'Conversation deleted'))
                flow.back()
              })
              .catch((e) => notice(problem(e, t))),
        },
      ],
    )
  }, [convAction, h.key, id, feedback, notice, t, flow])
  const handleForkConfirm = useCallback(
    ({ createWorktree }: { createWorktree: boolean }) => {
      const anchorMsgId = forkAnchorId
      if (!anchorMsgId) return
      void convAction
        .run(async () => {
          const forked = await mobile.forkConversation?.(h.key, id, anchorMsgId, { createWorktree })
          setForkAnchorId(null)
          if (forked?.id) {
            feedback('confirm')
            notice(forked.warning || t('已创建分叉对话', 'Forked into new conversation'))
            flow.open({ name: 'chat', hostId: h.key, conversationId: forked.id })
          }
        })
        .catch((e) => notice(problem(e, t)))
    },
    [forkAnchorId, convAction, h.key, id, feedback, notice, t, flow],
  )
  const handleCompactContext = useCallback(() => {
    void convAction
      .run(async () => {
        await mobile.compressContext?.(h.key, id)
        feedback('confirm')
        notice(t('已触发上下文压缩', 'Context compaction started'))
        show(false)
      })
      .catch((e) => notice(problem(e, t)))
  }, [convAction, h.key, id, feedback, notice, t])
  const handleClearContext = useCallback(() => {
    Alert.alert(
      t('清空当前上下文？', 'Clear conversation context?'),
      t(
        '将在对话中插入清空分割线，后续消息从零上下文继续。',
        'Inserts a context clear boundary so future turns start fresh.',
      ),
      [
        { text: t('取消', 'Cancel'), style: 'cancel' },
        {
          text: t('清空上下文', 'Clear context'),
          style: 'destructive',
          onPress: () =>
            void convAction
              .run(async () => {
                await mobile.clearContext?.(h.key, id)
                feedback('confirm')
                notice(t('已清空上下文', 'Context cleared'))
                show(false)
              })
              .catch((e) => notice(problem(e, t))),
        },
      ],
    )
  }, [convAction, h.key, id, feedback, notice, t])

  const item = useCallback(
    ({ item: m }: { item: Message }) => {
      const enteredAt = knownIdsRef.current.live.get(m.id)
      const animateEntry = enteredAt != null && Date.now() - enteredAt < 1200
      const rowLayout = rowLayoutByIdRef.current.get(m.id)
      return (
        <MessageRow
          m={m}
          gap={rowLayout?.gap ?? 8}
          showTimestamp={rowLayout?.showTimestamp ?? false}
          isFirstChronological={rowLayout?.isFirstChronological ?? false}
          isLatestSettledAssistant={finished === m.id}
          id={id}
          online={isOnline}
          writable={h.writable}
          bot={bot}
          botInk={tint?.ink}
          isBot={!!botId}
          wideBubble={wideBubble}
          hostId={h.key}
          hostLabel={h.label}
          highlight={highlight && anchor === m.id}
          deliveryIssue={m.role === 'user' ? deliveryIssuesByMessageId.get(m.id) : undefined}
          delegations={subagentPlacement.byMessageId.get(m.id)}
          compaction={compactionByMessageId.get(m.id)}
          showProgress={!!m.streaming && !hasActiveRun}
          animateEntry={animateEntry}
          onOpenTools={handleOpenTools}
          onOpenFile={setPreviewFile}
          onOpenConversation={handleOpenMentionedConversation}
          onOpenMemoryAttachment={setMemoryAttachment}
          onSendPrompt={handleSendPrompt}
          onQuote={!chat?.archived ? handleQuote : undefined}
          onSelectText={setSelectMessage}
          onOpenActions={setActionMessage}
        />
      )
    },
    [
      id,
      h.key,
      h.label,
      isOnline,
      h.writable,
      anchor,
      highlight,
      finished,
      bot,
      tint?.ink,
      botId,
      wideBubble,
      deliveryIssuesByMessageId,
      subagentPlacement.byMessageId,
      compactionByMessageId,
      hasActiveRun,
      chat?.archived,
      handleOpenTools,
      handleOpenMentionedConversation,
      handleSendPrompt,
      handleQuote,
    ],
  )

  const headerLeading = useMemo(
    () =>
      bot ? (
        <View
          style={[
            styles.centered,
            {
              width: 30,
              height: 30,
              borderRadius: 10,
              borderCurve: 'continuous',
              backgroundColor: tint?.halo ?? c.surface,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: c.border,
            },
          ]}
        >
          <BotFace bot={bot} size={20} />
        </View>
      ) : owner && owner !== title ? (
        <ProjectBadge name={owner} size={26} />
      ) : undefined,
    [bot, tint?.halo, c.surface, c.border, owner, title],
  )
  const statusDot = !stale
    ? undefined
    : h.status === 'connecting' || h.status === 'approval'
      ? c.sky
      : h.status === 'offline'
        ? c.muted
        : c.danger
  const handleHeaderTitle = useMemo(() => {
    if (botId) return () => flow.open({ name: 'bot', hostId: h.key, id: botId })
    if (canSwitchRuntime) return openRuntimePicker
    return undefined
  }, [botId, canSwitchRuntime, flow, h.key, openRuntimePicker])
  const actionHost = needsHostAction ? h : undefined
  const headerRight = useMemo(
    () => (
      <HeaderActionPill>
        {actionHost && <HostAction host={actionHost} compact />}
        <IconButton icon={Ellipsis} size={18} compact color={c.text} label={t('更多', 'More')} onPress={openMenu} />
      </HeaderActionPill>
    ),
    [actionHost, c.text, t, openMenu],
  )
  const listContentContainerStyle = useMemo(
    () => ({
      flexGrow: 1,
      justifyContent: 'flex-end' as const,
      paddingTop: 20,
      paddingBottom: 12,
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
    if (!chat?.warning && !older.busy && !chat?.hasMore) return undefined
    return (
      <>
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
      </>
    )
  }, [chat?.warning, older.busy, chat?.hasMore, olderError, isOnline, loadOlder, c.danger, t])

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
  const botEmptySubtitle = useMemo(() => {
    const modelShort = shortModelLabel(chat?.model)
    const agentName = bot?.agent || agent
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
      !chat?.compactionError &&
      !requestNoticeHost &&
      !showMissingAnchor
    ) {
      return undefined
    }
    return (
      <>
        {showSkeleton && <ChatSkeleton />}
        {showOfflineEmpty && (
          <Empty
            icon={MessageCircle}
            title={t('本机暂无对话记录', 'No local history')}
            body={t('可以先写草稿，重新连接后继续。', 'You can draft a message while offline.')}
          />
        )}
        {!!chat?.compactionError && (
          <View style={{ paddingHorizontal: 16, paddingTop: 10 }}>
            <SurfaceCard style={{ padding: 12, borderColor: c.danger }}>
              <Txt kind="meta" style={{ color: c.danger, lineHeight: 18 }}>
                {t(
                  `上下文压缩未完成：${chat.compactionError}`,
                  `Context compaction failed: ${chat.compactionError}`,
                )}
              </Txt>
            </SurfaceCard>
          </View>
        )}
        {subagentPlacement.headerSubagents.map((x) => (
          <Delegation
            key={`${x.id}:${x.currentTaskId ?? ''}`}
            hostKey={h.key}
            hostLabel={h.label}
            writable={h.writable}
            id={id}
            agent={x}
          />
        ))}
        {turn.activity.needsHeaderIndicator && (
          <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 }}>
            <LiveTurnIndicator
              label={turn.activity.label}
              detail={turn.activity.detail}
              since={headerIndicatorSince}
              retryAtMs={turn.activity.retryAtMs}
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
      </>
    )
  }, [
    loading,
    chatLoaded,
    hasMessages,
    hasPending,
    hasHeaderSubagents,
    isOffline,
    h.key,
    h.label,
    h.writable,
    id,
    subagentPlacement.headerSubagents,
    turn.activity,
    headerIndicatorSince,
    chat?.compactionError,
    c.danger,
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
    chat?.todos?.length || chat?.plan?.plan?.trim() || (chat?.goal && (chat.goal.objective?.trim() || chat.goal.criteria.length > 0)),
  )

  return (
    <>
      <Header
        borderless
        title={title}
        subtitle={sub}
        subtitleDot={statusDot}
        subtitleEllipsizeMode={narrowHeading ? 'middle' : 'tail'}
        leading={headerLeading}
        onBack={flow.back}
        onTitle={handleHeaderTitle}
        right={headerRight}
      />
      {!!error && (
        <View style={{ paddingHorizontal: 16 + extraPad, paddingVertical: 6 }}>
          <Button label={error + ' · ' + t('重试', 'Retry')} variant="secondary" onPress={read} />
        </View>
      )}
      <View style={chatStyles.flex1} onLayout={handleContainerLayout}>
        <View style={chatStyles.flex1}>
          <TopSyncBar visible={showSyncBar} />
          <MissedAnchorBanner missed={missed} anchor={anchor} onRetry={timeline.retry} />
          <LiveTurnActivityContext.Provider value={turn.activity}>
            <ReplyFileHandlerContext.Provider value={setPreviewFile}>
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
                  scrollEventThrottle={64}
                  ListFooterComponent={listFooter}
                  ListHeaderComponent={listHeader}
                />
              </ReplyImageContext.Provider>
            </ReplyFileHandlerContext.Provider>
          </LiveTurnActivityContext.Provider>
          {showStartEmpty && (
            <ChatEmptyCanvas
              bot={bot}
              tintHalo={tint?.halo}
              title={title}
              projectName={owner}
              botSubtitle={botEmptySubtitle}
              runtimeLabel={runtimeLabel}
              canSwitchRuntime={canSwitchRuntime}
              archived={Boolean(chat?.archived)}
              extraPad={extraPad}
              onOpenRuntime={openRuntimePicker}
              onSelectPrompt={handleSendPrompt}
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
          {!hasRelevant && hasWorkProgress && (
            <WorkProgressStrip todos={chat?.todos} plan={chat?.plan} goal={chat?.goal} />
          )}
          {queuedItems.length > 0 && (
            <QueuedFollowUpBar
              items={queuedItems}
              running={hasActiveRun}
              waitingOnPrompt={hasPending}
              interrupting={interruptingQueue || Boolean(turn.stopping)}
              canInterrupt={Boolean(hasActiveRun && turn.canStop && !turn.stopping)}
              onInterrupt={interruptForQueue}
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
              agentLabel={agent}
              onOpenInfo={openMenu}
              onOpenRuntime={canSwitchRuntime ? openRuntimePicker : undefined}
              onQueueFollowUp={handleQueueFollowUp}
              onSent={handleJumpLatest}
            />
          </ComposerPopoverContext.Provider>
        </View>
      </View>
      {menu && (
        <Sheet title={title} close={() => show(false)}>
          <View style={styles.pad}>
            <SurfaceCard style={{ padding: 14, gap: 10 }}>
              <View style={{ gap: 2 }}>
                <Txt kind="meta">{t('对话来源', 'Conversation source')}</Txt>
                <Txt kind="label" selectable>
                  {join(owner !== title && owner, h.label, agent, chat?.model, chat?.reasoningEffort)}
                </Txt>
              </View>
              {chat?.contextUsage && (
                <ContextUsageCard
                  usage={chat.contextUsage}
                  compacting={chat.compacting}
                  compactionError={chat.compactionError}
                  busy={convAction.busy}
                  onCompact={
                    canMutateConversation && !chat.runId && hasMessages && mobile.compressContext
                      ? handleCompactContext
                      : undefined
                  }
                  onClear={
                    canMutateConversation && !chat.runId && hasMessages && mobile.clearContext
                      ? handleClearContext
                      : undefined
                  }
                />
              )}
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
                chat?.model,
                chat?.reasoningEffort,
                chat?.runId ? t('运行中', 'Running') : undefined,
              )}
              onPress={() => {
                show(false)
                setRuntimeOpen(true)
              }}
            />
          )}
          {canMutateConversation && !!mobile.updateConversation && (
            <Row
              icon={Pencil}
              title={t('重命名对话', 'Rename conversation')}
              onPress={() => {
                show(false)
                setRenameOpen(true)
              }}
            />
          )}
          {canMutateConversation && !!mobile.updateConversation && (
            <Row
              icon={thread?.pinned ? PinOff : Pin}
              title={thread?.pinned ? t('取消置顶', 'Unpin conversation') : t('置顶对话', 'Pin conversation')}
              onPress={handleTogglePin}
            />
          )}
          {canForkConversation && !!latestForkableMessageId && (
            <Row
              icon={GitFork}
              title={t('分叉新对话', 'Fork conversation')}
              subtitle={
                canForkWorktree
                  ? t('可选择创建独立 Git Worktree 并行推进', 'Optional isolated Git worktree for parallel edits')
                  : t('从当前进度复制上下文到新对话', 'Copy current history into a new conversation')
              }
              onPress={() => {
                show(false)
                setForkAnchorId(latestForkableMessageId)
              }}
            />
          )}
          {canMutateConversation && !chat?.contextUsage && !chat?.runId && hasMessages && !!mobile.compressContext && (
            <Row
              icon={Sparkles}
              title={t('压缩上下文', 'Compact context')}
              onPress={handleCompactContext}
            />
          )}
          <Row
            icon={RefreshCw}
            title={t('刷新对话', 'Refresh conversation')}
            onPress={() => {
              show(false)
              void read()
            }}
          />
          {canMutateConversation && !botId && !!mobile.updateConversation && (
            <Row
              icon={Archive}
              title={t('归档对话', 'Archive conversation')}
              onPress={handleArchiveConversation}
            />
          )}
          {isOnline && h.writable && !botId && !!mobile.deleteConversation && (
            <Row
              icon={Trash2}
              iconColor={c.danger}
              title={t('删除对话', 'Delete conversation')}
              onPress={handleDeleteConversation}
            />
          )}
        </Sheet>
      )}
      {renameOpen && (
        <RenameConversationSheet
          initialTitle={title}
          busy={convAction.busy}
          onSubmit={handleRenameConversation}
          onClose={() => setRenameOpen(false)}
        />
      )}
      {forkAnchorId && (
        <ForkConversationSheet
          canWorktree={canForkWorktree}
          busy={convAction.busy}
          onConfirm={handleForkConfirm}
          onClose={() => setForkAnchorId(null)}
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
          currentReasoning={chat?.reasoningEffort}
          runtimeLocked={chat?.runtimeLocked}
          running={Boolean(chat?.runId)}
          close={() => setRuntimeOpen(false)}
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
          canInterrupt={Boolean(chat?.runId && turn.canStop && !turn.stopping)}
          interrupting={interruptingQueue || Boolean(turn.stopping)}
          onInterrupt={() => {
            interruptForQueue()
            setQueueSheetOpen(false)
          }}
          onEdit={editQueuedItem}
          onClose={() => setQueueSheetOpen(false)}
        />
      )}
      {actionMessage && (
        <MessageActionsSheet
          message={actionMessage}
          archived={Boolean(chat?.archived)}
          canFork={Boolean(canForkConversation && !actionMessage.streaming && !actionMessage.id.startsWith('local:'))}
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
          onForkFromHere={() => {
            const anchorId = actionMessage.id
            setActionMessage(null)
            setTimeout(() => setForkAnchorId(anchorId), 60)
          }}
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

