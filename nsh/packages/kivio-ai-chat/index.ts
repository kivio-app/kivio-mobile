// Public barrel for `nsh/packages/kivio-ai-chat` (Track C).
// Standalone, reusable NSH 0.10.0 AI Agent Chat & Developer Inspector library.
import type {
  Answers,
  CompactionMarker,
  ContextUsage,
  GoalState,
  Message,
  Pending,
  PlanState,
  Subagent,
  TodoItem,
  Upload,
} from '../../src/core/types'

// Shared scaffold contract interfaces (preserved for Track E compatibility)
export interface ChatTimelineItem {
  id: string
  message: Message
  compactionsAfter?: CompactionMarker[]
}

export interface ChatComposerSuggestion {
  id: string
  trigger: '/' | '$' | '@'
  label: string
  insertText: string
  description?: string
  meta?: string
}

export interface ChatInspectorProps {
  todos?: TodoItem[]
  plan?: PlanState
  goal?: GoalState
  contextUsage?: ContextUsage
  compacting?: boolean
  compactionError?: string
  onCompact?: () => void
  onClearContext?: () => void
}

export interface ChatPromptCardProps {
  pending: Pending
  busy?: boolean
  onAnswer: (answers: Answers | boolean) => void
}

export interface ChatSubagentCardProps {
  subagent: Subagent
  onOpenThread?: (threadId: string) => void
  onCancel?: (taskId: string) => void
}

export interface ChatComposerValue {
  text: string
  uploads: Upload[]
  quotedText?: string
}

// 1. Composer tokens, mentions, quotable passages & follow-up queue helpers
export {
  applyComposerToken,
  buildMentionSuggestions,
  buildSlashSuggestions,
  extractQuotablePassages,
  findActiveComposerToken,
  formatComposerConversationMention,
  formatComposerFileMention,
  formatComposerPluginMention,
  formatQuotedMarkdown,
  inferExternalAgentId,
  insertTriggerAtCursor,
  isComposerBoundary,
  isTokenAtMessageStart,
  isValidConversationMentionId,
  popoverGroupLabel,
  prettifyConversationMentions,
  resolveSendPresentation,
  scanComposerTokens,
  scoreQueryMatch,
  segmentUserMessageTokens,
  skillSlashSlug,
} from './composerTokens'
export type {
  ActionCommandId,
  ActiveTurnSendMode,
  ComposerPluginEntry,
  ComposerToken,
  ComposerTrigger,
  InlineMessageSegment,
  MentionSuggestion,
  QueuedFollowUp,
  QuotablePassage,
  SendButtonPresentation,
  SlashItemKind,
  SlashSuggestion,
} from './composerTokens'

// 2. Subagent & system XML envelope parser
export {
  formatDurationMs,
  formatSubagentStatus,
  isSystemOrSubagentNotice,
  normalizeSubagentStatus,
  parseSubagentNotice,
  stripUserRuntimeEnvelope,
  summarizeSubagentNotice,
} from './subagentParser'
export type {
  ParseSubagentNoticeOptions,
  ParsedSubagentNotice,
  ParsedTaskResult,
  SubagentTaskStatus,
} from './subagentParser'

// 3. Messages, streaming Markdown, Reasoning, Tool Work Log, Subagents & Deliverable Diff
export {
  AssistantMessageCard,
  DelegationCard,
  DeliverableDiffCard,
  HtmlRenderCard,
  ReasoningFold,
  SubagentNoticeCard,
  TurnWorkLog,
  UserMessageCard,
} from './messages'
export type {
  AssistantMessageCardProps,
  DelegationCardProps,
  DeliverableDiffCardProps,
  HtmlRenderCardProps,
  ReasoningFoldProps,
  SubagentNoticeCardProps,
  TurnWorkLogProps,
  UserMessageCardProps,
} from './messages'

// 4. Human-in-the-loop Approvals & Multi-choice Questions
export { ApprovalCard, QuestionCard } from './interactions'
export type { ApprovalCardProps, QuestionCardProps } from './interactions'

// 5. Work Progress Strip, Context Usage & Compaction Divider
export { CompactionDivider, ContextUsageCard, WorkProgressStrip } from './workState'
export type {
  CompactionDividerProps,
  ContextUsageCardProps,
  WorkProgressStripProps,
} from './workState'

// 6. Unified 2-Row AI Composer Capsule
export { AiComposer } from './composer'
export type { AiComposerProps } from './composer'

// 7. Developer Inspector (UnifiedDiffViewer, FileExplorerView, NativeTerminalView)
export { FileExplorerView, NativeTerminalView, UnifiedDiffViewer } from './devInspector'
export type {
  FileExplorerViewProps,
  NativeTerminalViewProps,
  UnifiedDiffViewerProps,
} from './devInspector'

// 8. Shared helpers & diff/question utilities
export {
  SYNTAX_COLORS,
  buildThemedHtml,
  canAnswer,
  choiceBounds,
  formatCodeQuote,
  formatTokenCount,
  friendlyToolInfo,
  goalStatusInfo,
  isImageName,
  isTextDataUrl,
  parseFileLinkTarget,
  parsePatch,
  reviewQuote,
} from './utils'
export type { ChangeLine, FriendlyToolInfo, GoalTone, PatchFile } from './utils'
