// ConversationScreen — Full-featured NSH 0.10.0 AI conversation timeline, composer, and sheets.
import {
  Clipboard,
  Scroll,
  Text,
  View,
  cleanup,
  computed,
  effect,
  keyboardFrame,
  mount,
  openUrl,
  safeArea,
  signal,
  Storage,
  untracked,
  type ScrollRef,
} from 'nsh'
import { Button, TextView } from 'nsh/base'
import {
  AiComposer,
  ApprovalCard,
  AssistantMessageCard,
  CompactionDivider,
  ContextUsageCard,
  DelegationCard,
  QuestionCard,
  UserMessageCard,
  WorkProgressStrip,
  extractQuotablePassages,
  formatCodeQuote,
  formatQuotedMarkdown,
  type ActionCommandId,
  type ComposerPluginEntry,
  type QueuedFollowUp,
  type QuotablePassage,
} from '../../packages/kivio-ai-chat'
import {
  Badge,
  BotFace,
  ChatSkeleton,
  ConnectionStatus,
  DeviceEmblem,
  EmptyState,
  Field,
  FilterPill,
  Glyph,
  Header,
  HeaderActionPill,
  IconButton,
  KivioButton,
  KivioProvider,
  KivioSheet,
  LoadingView,
  ProjectBadge,
  Row,
  RunStatusBadge,
  Section,
  SurfaceCard,
  ToggleRow,
  TopSyncBar,
  Txt,
  confirmDestructive,
  useKivioKit,
  useReadingExtraPad,
} from '../../packages/kivio-ui'
import {
  DEMO_CONV_MAIN,
  DEMO_HOST_MAC,
  enterDemoMode,
  mobile,
  type Agent,
  type Answers,
  type Artifact,
  type Delivery,
  type Host,
  type Message,
  type MessageAttachment,
  type Pending,
  type Subagent,
  type Upload,
} from '../core'

// ---------------------------------------------------------------------------
// Public Props & Shared Draft-Quote Bus
// ---------------------------------------------------------------------------

export interface ConversationScreenProps {
  hostId: string
  conversationId: string
  anchorMessageId?: string
  interactionId?: string
  onBack: () => void
  onOpenChat: (
    hostId: string,
    conversationId: string,
    opts?: { messageId?: string; interactionId?: string },
  ) => void
  onOpenTools: (
    hostId: string,
    conversationId: string,
    initial: 'files' | 'diff' | 'terminal' | 'output' | 'preview',
    opts?: { diffId?: string; initialPath?: string; initialFolder?: string },
  ) => void
  onOpenBot?: (hostId: string, botId: string) => void
  onOpenDevice?: (hostId: string) => void
  onOpenUsage?: () => void
  onNewChat?: (hostId: string, projectId?: string) => void
}

interface PendingQuoteEntry {
  text: string
  seq: number
}

const pendingQuotes = signal<Record<string, PendingQuoteEntry>>({})
let quoteSeq = 0

function scopeKey(hostId: string, cid: string): string {
  return `${hostId}::${cid}`
}

/**
 * Drop a code/diff/file quote directly into a conversation's composer from another screen
 * (e.g. `DevelopmentScreen`'s `onQuote`). Safe to call before or while `ConversationScreen` is mounted.
 */
export function quoteIntoConversation(hostId: string, cid: string, text: string): void {
  const clean = text.trim()
  if (!clean) return
  quoteSeq += 1
  const key = scopeKey(hostId, cid)
  pendingQuotes.update((prev) => ({
    ...prev,
    [key]: { text: clean, seq: quoteSeq },
  }))
}

function consumePendingQuote(hostId: string, cid: string): void {
  const key = scopeKey(hostId, cid)
  pendingQuotes.update((prev) => {
    if (!(key in prev)) return prev
    const next = { ...prev }
    delete next[key]
    return next
  })
}

// ---------------------------------------------------------------------------
// Local Helpers
// ---------------------------------------------------------------------------

const REASONING_LEVELS: readonly { id: string; zh: string; en: string }[] = [
  { id: '', zh: '默认', en: 'Default' },
  { id: 'low', zh: '低', en: 'Low' },
  { id: 'medium', zh: '中', en: 'Medium' },
  { id: 'high', zh: '高', en: 'High' },
  { id: 'xhigh', zh: '极高', en: 'XHigh' },
]

function shortModelName(model?: string): string {
  if (!model) return ''
  const parts = model.split('/')
  const leaf = parts[parts.length - 1] ?? model
  return leaf.replace(/-\d{8}$/, '')
}

function formatErrorMessage(err: unknown, zh: boolean): string {
  if (err instanceof Error && err.message) {
    const code = err.message.trim()
    if (code === 'OFFLINE') return zh ? '电脑当前离线，请重连后再试' : 'Computer is offline'
    if (code === 'DENIED') return zh ? '当前电脑未授予此操作权限' : 'Action not permitted on this computer'
    if (code === 'STALE') return zh ? '状态已过期，请刷新后重试' : 'State changed; please refresh'
    if (code === 'INVALID') return zh ? '输入内容无效' : 'Invalid input'
    return err.message
  }
  return zh ? '操作失败，请稍后重试' : 'Action failed, please try again'
}

function guessFenceLang(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  const map: Record<string, string> = {
    ts: 'ts',
    tsx: 'tsx',
    js: 'js',
    jsx: 'jsx',
    rs: 'rust',
    py: 'python',
    go: 'go',
    swift: 'swift',
    json: 'json',
    md: 'markdown',
    markdown: 'markdown',
    yaml: 'yaml',
    yml: 'yaml',
    toml: 'toml',
    sh: 'bash',
    css: 'css',
    html: 'html',
  }
  return map[ext] ?? ''
}

function isMarkdownPath(path: string): boolean {
  return /\.(?:md|markdown|mdx)$/i.test(path)
}

function createClientMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return 'msg_' + crypto.randomUUID()
  }
  const hex = () => Math.floor((1 + Math.random()) * 0x10000).toString(16).slice(1)
  return `msg_${hex()}${hex()}-${hex()}-4${hex().slice(1)}-a${hex().slice(1)}-${hex()}${hex()}${hex()}`
}

function extractFileList(raw: unknown): { path: string; dir: boolean }[] {
  if (!raw || typeof raw !== 'object') return []
  const rec = raw as Record<string, unknown>
  const arr = Array.isArray(rec.entries) ? rec.entries : Array.isArray(raw) ? raw : []
  const out: { path: string; dir: boolean }[] = []
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const p = typeof r.path === 'string' ? r.path : ''
    if (!p) continue
    out.push({ path: p, dir: r.kind === 'dir' || r.dir === true })
  }
  return out
}

// ---------------------------------------------------------------------------
// ChatEmptyCanvas
// ---------------------------------------------------------------------------

function ChatEmptyCanvas(props: {
  bot?: Host['bots'][number]
  title: string
  projectName?: string
  runtimeLabel?: string
  canSwitchRuntime: boolean
  archived: boolean
  onOpenRuntime: () => void
  onSelectPrompt: (prompt: string) => void
}) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const starters = computed(() =>
    props.bot
      ? [
          kit.t('你现在能帮我做什么？', 'What can you help me with?'),
          kit.t('整理一下当前进展', 'Summarize current progress'),
          kit.t('列出待处理事项', 'List pending action items'),
        ]
      : [
          kit.t('总结最近的代码改动', 'Summarize recent code changes'),
          kit.t('梳理当前项目结构', 'Walk through the project structure'),
          kit.t('帮我排查一个问题', 'Help me debug an issue'),
        ],
  )

  return (
    <View
      testID="conv-empty-canvas"
      style={{
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 24,
        paddingVertical: 36,
        gap: 12,
      }}
    >
      <If
        when={props.bot}
        else={<ProjectBadge name={props.projectName || props.title} size={48} />}
      >
        {(b) => (
          <BotFace
            id={b().id}
            name={b().name}
            avatar={b().avatar}
            color={b().color}
            size={64}
            paused={b().paused}
          />
        )}
      </If>

      <View style={{ alignItems: 'center', gap: 6, maxWidth: 320 }}>
        <Txt kind="title" align="center" numberOfLines={2} style={{ fontSize: 18.5, lineHeight: 25 }}>
          {props.title}
        </Txt>
        <If when={Boolean(props.runtimeLabel || props.canSwitchRuntime)}>
          <FilterPill
            label={props.runtimeLabel || kit.t('默认模型', 'Default model')}
            chevron={props.canSwitchRuntime}
            onPress={() => {
              if (props.canSwitchRuntime) props.onOpenRuntime()
            }}
          />
        </If>
      </View>

      <If when={!props.archived}>
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            justifyContent: 'center',
            gap: 8,
            maxWidth: 360,
            marginTop: 6,
          }}
        >
          <Each of={starters()} key={(s) => s}>
            {(prompt) => (
              <Button
                accessibilityLabel={prompt()}
                onPress={() => {
                  kit.feedback('select')
                  props.onSelectPrompt(prompt())
                }}
                style={{
                  minHeight: 36,
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 999,
                  backgroundColor: p().card,
                  borderWidth: 1,
                  borderColor: p().border,
                }}
                activeStyle={{ backgroundColor: p().hover }}
              >
                <Txt kind="meta" color={p().secondary} weight="500" style={{ fontSize: 13.5 }}>
                  {prompt()}
                </Txt>
              </Button>
            )}
          </Each>
        </View>
      </If>
    </View>
  )
}

// ---------------------------------------------------------------------------
// ConversationScreen
// ---------------------------------------------------------------------------

type ActiveSheet =
  | null
  | { kind: 'more' }
  | { kind: 'runtime' }
  | { kind: 'rename' }
  | { kind: 'fork'; messageId: string }
  | { kind: 'queue' }
  | { kind: 'actions'; message: Message }
  | { kind: 'selectQuote'; message: Message }
  | { kind: 'filePreview'; path: string; lineStart?: number; lineEnd?: number }
  | { kind: 'memory'; name: string; path: string; content?: string }

export function ConversationScreen(props: ConversationScreenProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const isZh = computed(() => kit.locale() === 'zh')
  const extraPad = () => useReadingExtraPad()

  // Core reactive state slices
  const host = computed(() => mobile.hostByKey(props.hostId)())
  const chat = computed(() => mobile.chatById(props.hostId, props.conversationId)())
  const thread = computed(() => host()?.threads.find((t) => t.id === props.conversationId))
  const optimistic = computed(() => mobile.optimisticMessagesFor(props.hostId, props.conversationId)())
  const followUps = computed(() => mobile.followUpsFor(props.hostId, props.conversationId)())

  const bot = computed(() => {
    const botId = chat()?.botId ?? thread()?.botId
    return botId ? host()?.bots.find((b) => b.id === botId) : undefined
  })
  const project = computed(() => {
    const projectId = chat()?.projectId ?? thread()?.projectId
    return projectId ? host()?.projects.find((g) => g.id === projectId) : undefined
  })
  const setGroup = computed(() => {
    const setId = chat()?.setId ?? thread()?.setId
    return setId ? host()?.sets.find((g) => g.id === setId) : undefined
  })
  const pendingList = computed(() =>
    (host()?.pending ?? []).filter((item) => item.conversationId === props.conversationId),
  )
  const deliveriesForChat = computed(() =>
    (host()?.deliveries ?? []).filter((d) => d.conversationId === props.conversationId),
  )

  const multiHost = computed(() => mobile.hosts().length > 1)
  const allEnvIds = computed(() => mobile.hosts().map((h) => h.environmentId))

  const online = computed(() => host()?.status === 'online')
  const writable = computed(() => Boolean(online() && host()?.writable))
  const archived = computed(() => Boolean(chat()?.archived || thread()?.archived))
  const running = computed(() => Boolean(chat()?.runId))
  const pinned = computed(() => Boolean(thread()?.pinned))

  const title = computed(
    () => chat()?.title || thread()?.title || bot()?.name || kit.t('对话', 'Conversation'),
  )

  const runtimeLabel = computed(() => {
    const c = chat()
    const model = shortModelName(c?.model)
    const agent = c?.agent || thread()?.agent || bot()?.agent || ''
    const effort = c?.reasoningEffort ? ` · ${c.reasoningEffort}` : ''
    if (model) return `${model}${effort}`
    return agent || kit.t('默认代理', 'Default agent')
  })

  const headerSubtitle = computed(() => {
    const parts: string[] = []
    const proj = project()?.name || setGroup()?.name
    if (proj) parts.push(proj)
    if (multiHost() && host()?.label) parts.push(host()!.label)
    const rt = runtimeLabel()
    if (rt) parts.push(rt)
    return parts.join(' · ')
  })

  const subtitleDot = computed(() => {
    const h = host()
    if (!h) return p().muted
    if (running()) return p().sky
    if (h.status === 'online') return p().success
    if (h.status === 'connecting') return p().sky
    if (h.status === 'approval' || h.status === 'login') return p().warning
    if (h.status === 'revoked' || h.status === 'mismatch') return p().danger
    return p().muted
  })

  // Screen-local UI state
  const refreshing = signal(false)
  const loadingOlder = signal(false)
  const actionBusy = signal(false)
  const stopping = signal(false)
  const activeSheet = signal<ActiveSheet>(null)
  const draftText = signal('')
  const quotedText = signal('')
  const isNearBottom = signal(true)
  const unseenCount = signal(0)
  const compactionErrorDismissed = signal<string | null>(null)
  const focusedInteractionId = signal<string | undefined>(undefined)

  // Composer autocomplete remote sources
  const skillsList = signal<{ id: string; name: string; description?: string; argumentHint?: string }[]>([])
  const externalCmds = signal<
    { name: string; slash: string; description?: string; argumentHint?: string; isSkill?: boolean }[]
  >([])
  const pluginsList = signal<ComposerPluginEntry[]>([])
  const searchedFiles = signal<{ path: string; dir: boolean }[]>([])

  // Sheet sub-states
  const agentsList = signal<Agent[]>([])
  const agentsLoading = signal(false)
  const selectedAgentId = signal<string>('')
  const selectedModelId = signal<string>('')
  const selectedProviderId = signal<string | undefined>(undefined)
  const selectedReasoning = signal<string>('')

  const renameDraft = signal('')
  const forkWorktree = signal(false)

  const filePreviewContent = signal('')
  const filePreviewLoading = signal(false)
  const filePreviewError = signal('')
  const filePreviewRaw = signal(false)

  const memoryContent = signal('')
  const memoryLoading = signal(false)

  // Track scroll & message counts
  let scrollRef: ScrollRef | null = null
  let lastSeenMsgCount = 0
  let dispatchingFollowUp = false
  let fileSearchTimer: ReturnType<typeof setTimeout> | null = null
  let draftSaveTimer: ReturnType<typeof setTimeout> | null = null
  let focusClearTimer: ReturnType<typeof setTimeout> | null = null

  cleanup(() => {
    if (fileSearchTimer) clearTimeout(fileSearchTimer)
    if (draftSaveTimer) clearTimeout(draftSaveTimer)
    if (focusClearTimer) clearTimeout(focusClearTimer)
  })

  // Auto-clearing gentle focus wash when deep-linking directly to a pending interaction
  effect(() => {
    const targetId = props.interactionId
    if (focusClearTimer) {
      clearTimeout(focusClearTimer)
      focusClearTimer = null
    }
    queueMicrotask(() => {
      focusedInteractionId.set(targetId)
      if (targetId) {
        focusClearTimer = setTimeout(() => {
          focusClearTimer = null
          focusedInteractionId.set(undefined)
        }, 2200)
      }
    })
  })

  // Hydrate conversation on open / id change (strictly tracks only hostId, conversationId, anchorMessageId)
  let openEpoch = 0
  effect(() => {
    const hKey = props.hostId
    const cid = props.conversationId
    const anchor = props.anchorMessageId
    if (!hKey || !cid) return
    const epoch = ++openEpoch

    untracked(() => {
      const h = host()
      const c = chat()
      const th = thread()
      const proj = project()
      const saved = h?.drafts[cid] ?? ''
      const unreadNotices = (h?.notices ?? []).filter((n) => n.conversationId === cid && !n.read)
      const cwd = c?.cwd ?? proj?.workspaceRoot
      const agentId = c?.agentId ?? 'builtin'
      const projectId = c?.projectId ?? th?.projectId

      queueMicrotask(() => {
        if (epoch !== openEpoch) return
        draftText.set(saved)
        compactionErrorDismissed.set(null)
        unseenCount.set(0)
        isNearBottom.set(true)
        refreshing.set(true)

        void mobile
          .open(hKey, cid, anchor)
          .catch(() => {})
          .finally(() => {
            if (epoch === openEpoch) refreshing.set(false)
          })

        for (const notice of unreadNotices) {
          void mobile.markRead(hKey, notice.id).catch(() => {})
        }

        void mobile
          .skills(hKey, cwd)
          .then((res) => {
            if (epoch === openEpoch) skillsList.set(res)
          })
          .catch(() => {})
        if (mobile.slashCommands) {
          void mobile
            .slashCommands(hKey, agentId, cid, projectId)
            .then((res) => {
              if (epoch === openEpoch) externalCmds.set(res)
            })
            .catch(() => {})
        }
        if (mobile.composerPlugins) {
          void mobile
            .composerPlugins(hKey, agentId, cid, projectId)
            .then((res) => {
              if (epoch === openEpoch) pluginsList.set(res)
            })
            .catch(() => {})
        }
      })
    })
  })

  // Consume external quote requests from `quoteIntoConversation()`
  effect(() => {
    const hKey = props.hostId
    const cid = props.conversationId
    const entry = pendingQuotes()[scopeKey(hKey, cid)]
    if (!entry) return
    queueMicrotask(() => {
      quotedText.set(entry.text)
      consumePendingQuote(hKey, cid)
    })
  })

  // Merge authoritative `chat.messages` with optimistic outbox messages
  const mergedMessages = computed<Message[]>(() => {
    const base = chat()?.messages ?? []
    const opt = optimistic()
    if (!opt.length) return base

    const existingIds = new Set(base.map((m) => m.id))
    const recentUserTexts = new Set(
      base
        .slice(-6)
        .filter((m) => m.role === 'user')
        .map((m) => m.content.trim()),
    )

    const extras: Message[] = []
    for (const item of opt) {
      if (existingIds.has(item.id)) continue
      if (item.status !== 'rejected' && item.text.trim() && recentUserTexts.has(item.text.trim())) {
        continue
      }
      extras.push({
        id: item.id,
        role: 'user',
        content: item.text,
        createdAt: item.createdAt,
        attachments: item.uploads?.map((u) => ({ name: u.name, mimeType: u.mimeType })),
      })
    }
    return extras.length ? [...base, ...extras] : base
  })

  // Partition subagents: attached to a message vs unattached header subagents
  const subagentsByMessage = computed(() => {
    const map = new Map<string, Subagent[]>()
    const header: Subagent[] = []
    const msgIds = new Set(mergedMessages().map((m) => m.id))
    for (const sub of chat()?.subagents ?? []) {
      if (sub.parentMessageId && msgIds.has(sub.parentMessageId)) {
        const list = map.get(sub.parentMessageId) ?? []
        list.push(sub)
        map.set(sub.parentMessageId, list)
      } else {
        header.push(sub)
      }
    }
    return { map, header }
  })

  // Map compactions by `afterMessageId`
  const compactionsByMessage = computed(() => {
    const map = new Map<string, NonNullable<NonNullable<ReturnType<typeof chat>>['compactions']>>()
    const orphan: NonNullable<NonNullable<ReturnType<typeof chat>>['compactions']> = []
    const msgIds = new Set(mergedMessages().map((m) => m.id))
    for (const marker of chat()?.compactions ?? []) {
      if (marker.afterMessageId && msgIds.has(marker.afterMessageId)) {
        const list = map.get(marker.afterMessageId) ?? []
        list.push(marker)
        map.set(marker.afterMessageId, list)
      } else {
        orphan.push(marker)
      }
    }
    return { map, orphan }
  })

  // Smart auto-scroll when new messages arrive or streaming updates
  effect(() => {
    const list = mergedMessages()
    const last = list[list.length - 1]
    const sigLen = list.length
    const _streamTick = last?.streaming ? (last.content.length + (last.reasoning?.length ?? 0)) : 0
    void _streamTick

    const near = untracked(() => isNearBottom())
    if (sigLen > lastSeenMsgCount) {
      const delta = sigLen - lastSeenMsgCount
      lastSeenMsgCount = sigLen
      if (near) {
        scrollRef?.scrollToEnd({ animated: false })
        if (untracked(() => unseenCount()) !== 0) {
          queueMicrotask(() => unseenCount.set(0))
        }
      } else {
        queueMicrotask(() => unseenCount.update((n) => n + delta))
      }
    } else if (last?.streaming && near) {
      scrollRef?.scrollToEnd({ animated: false })
    }
  })

  // Auto-dispatch next follow-up when turn finishes & no pending interactions block it
  effect(() => {
    const busyNow = running()
    const pendingNow = pendingList().length > 0
    const queuedCount = followUps().length
    const canWrite = writable()
    if (busyNow || pendingNow || queuedCount === 0 || !canWrite || dispatchingFollowUp) return
    const hKey = props.hostId
    const cid = props.conversationId
    queueMicrotask(() => {
      if (dispatchingFollowUp) return
      const next = mobile.shiftFollowUp(hKey, cid)
      if (!next) return
      dispatchingFollowUp = true
      void performSend({
        text: next.text,
        uploads: next.uploads ?? [],
        skillId: next.skillId,
      }).finally(() => {
        dispatchingFollowUp = false
      })
    })
  })

  // Draft persistence
  const handleChangeDraft = (next: string) => {
    draftText.set(next)
    if (draftSaveTimer) clearTimeout(draftSaveTimer)
    draftSaveTimer = setTimeout(() => {
      void mobile.draft(props.hostId, props.conversationId, next).catch(() => {})
    }, 220)
  }

  const uploads = computed<Upload[]>(() => host()?.uploads[props.conversationId] ?? [])

  const handleAddUploads = (added: Upload[]) => {
    const next = [...uploads(), ...added]
    void mobile.draftUploads(props.hostId, props.conversationId, next).catch((err) => {
      kit.notice(formatErrorMessage(err, isZh()), 'danger')
    })
  }

  const handleRemoveUpload = (index: number) => {
    const next = uploads().filter((_, i) => i !== index)
    void mobile.draftUploads(props.hostId, props.conversationId, next).catch(() => {})
  }

  // Workspace file search for `@` mention autocomplete
  const handleMentionQueryChange = (query: string) => {
    if (!online()) return
    if (fileSearchTimer) clearTimeout(fileSearchTimer)
    fileSearchTimer = setTimeout(() => {
      void mobile
        .development(props.hostId, 'dock_fs_search', {
          workdir: chat()?.cwd ?? project()?.workspaceRoot,
          conversationId: props.conversationId,
          query,
        })
        .then((res) => searchedFiles.set(extractFileList(res)))
        .catch(() => {})
    }, 120)
  }

  // Send message (with optimistic outbox projection)
  const performSend = async (payload: {
    text: string
    uploads: Upload[]
    quotedText?: string
    skillId?: string
  }) => {
    const combined = payload.quotedText?.trim()
      ? payload.text.trim()
        ? `${payload.quotedText.trim()}\n\n${payload.text.trim()}`
        : payload.quotedText.trim()
      : payload.text.trim()
    if (!combined && payload.uploads.length === 0) return

    const clientMsgId = createClientMessageId()
    mobile.pushOptimisticMessage({
      id: clientMsgId,
      hostKey: props.hostId,
      conversationId: props.conversationId,
      text: combined,
      status: online() ? 'sending' : 'queued',
      uploads: payload.uploads,
    })

    draftText.set('')
    quotedText.set('')
    isNearBottom.set(true)
    unseenCount.set(0)
    void mobile.draft(props.hostId, props.conversationId, '').catch(() => {})
    if (payload.uploads.length > 0) {
      void mobile.draftUploads(props.hostId, props.conversationId, []).catch(() => {})
    }

    try {
      await mobile.send(
        props.hostId,
        props.conversationId,
        combined,
        payload.uploads,
        payload.skillId,
        undefined,
        clientMsgId,
      )
      mobile.clearOptimisticMessage(props.hostId, props.conversationId, clientMsgId)
      scrollRef?.scrollToEnd({ animated: false })
    } catch (err) {
      const msg = formatErrorMessage(err, isZh())
      mobile.pushOptimisticMessage({
        id: clientMsgId,
        hostKey: props.hostId,
        conversationId: props.conversationId,
        text: combined,
        status: 'rejected',
        error: msg,
        uploads: payload.uploads,
      })
      kit.notice(msg, 'danger')
    }
  }

  const handleQueueFollowUp = (payload: {
    text: string
    uploads: Upload[]
    quotedText?: string
    skillId?: string
  }) => {
    const combined = payload.quotedText?.trim()
      ? payload.text.trim()
        ? `${payload.quotedText.trim()}\n\n${payload.text.trim()}`
        : payload.quotedText.trim()
      : payload.text.trim()
    if (!combined && payload.uploads.length === 0) return
    mobile.enqueueFollowUp(props.hostId, props.conversationId, combined, {
      skillId: payload.skillId,
      uploads: payload.uploads,
    })
    draftText.set('')
    quotedText.set('')
    void mobile.draft(props.hostId, props.conversationId, '').catch(() => {})
    kit.notice(kit.t('已加入待发队列', 'Added to follow-up queue'), 'info')
  }

  const handleStopRun = async () => {
    const runId = chat()?.runId
    if (!runId || stopping()) return
    stopping.set(true)
    try {
      await mobile.stopRun(props.hostId, props.conversationId, runId)
      kit.feedback('confirm')
      kit.notice(kit.t('已停止生成', 'Stopped generation'))
    } catch (err) {
      kit.notice(formatErrorMessage(err, isZh()), 'danger')
    } finally {
      stopping.set(false)
    }
  }

  const handleInterruptAndSend = async (item?: QueuedFollowUp) => {
    const target = item ?? queuedForComposer()[0]
    if (!target) return
    const runId = chat()?.runId
    mobile.removeFollowUp(props.hostId, props.conversationId, target.id)
    if (runId) {
      stopping.set(true)
      try {
        await mobile.stopRun(props.hostId, props.conversationId, runId)
      } catch {
        // continue sending even if run already ended
      } finally {
        stopping.set(false)
      }
    }
    await performSend({
      text: target.text,
      uploads: target.uploads,
      skillId: target.skillId,
    })
  }

  const handleEditQueued = (item: QueuedFollowUp) => {
    mobile.removeFollowUp(props.hostId, props.conversationId, item.id)
    handleChangeDraft(item.text)
    if (item.uploads.length > 0) {
      void mobile.draftUploads(props.hostId, props.conversationId, item.uploads).catch(() => {})
    }
    if (activeSheet()?.kind === 'queue') activeSheet.set(null)
  }

  const queuedForComposer = computed<QueuedFollowUp[]>(() =>
    followUps().map((f) => ({
      id: f.id,
      text: f.text,
      uploads: f.uploads ?? [],
      skillId: f.skillId,
      createdAt: f.createdAt,
    })),
  )

  // Interaction answers (Approval / Consent / Question)
  const handleAnswerPending = async (pending: Pending, ans: Answers | boolean) => {
    try {
      await mobile.answer(props.hostId, pending, ans)
      kit.feedback('confirm')
      kit.notice(
        typeof ans === 'boolean'
          ? ans
            ? kit.t('已批准执行', 'Approved')
            : kit.t('已拒绝执行', 'Denied')
          : kit.t('已提交回答', 'Answer submitted'),
        'success',
      )
    } catch (err) {
      const msg = formatErrorMessage(err, isZh())
      kit.notice(msg, 'danger')
      throw err
    }
  }

  // Delivery helpers
  const deliveryForMessage = (msg: Message): Delivery | undefined => {
    const opt = optimistic().find((o) => o.id === msg.id)
    if (opt && (opt.status === 'rejected' || opt.status === 'queued')) {
      return {
        id: opt.id,
        conversationId: props.conversationId,
        createdAt: opt.createdAt,
        state: opt.status,
        text: opt.text,
        error: opt.error,
        command: 'chat_send_message',
        messageId: opt.id,
      }
    }
    return deliveriesForChat().find(
      (d) =>
        (d.messageId && d.messageId === msg.id) ||
        (d.state !== 'accepted' && d.text && d.text.trim() === msg.content.trim()),
    )
  }

  const handleReconcileDelivery = (d: Delivery) => {
    void mobile
      .reconcile(props.hostId, d.id)
      .then(() => kit.notice(kit.t('已核对发送状态', 'Delivery reconciled'), 'success'))
      .catch((err) => kit.notice(formatErrorMessage(err, isZh()), 'danger'))
  }

  const handleRestoreDelivery = (d: Delivery) => {
    mobile.clearOptimisticMessage(props.hostId, props.conversationId, d.id)
    if (d.text) handleChangeDraft(d.text)
    void mobile.cancel(props.hostId, d.id, true).catch(() => {})
    kit.notice(kit.t('已恢复到输入框', 'Restored to draft'))
  }

  const handleDismissDelivery = (d: Delivery) => {
    mobile.clearOptimisticMessage(props.hostId, props.conversationId, d.id)
    void mobile.cancel(props.hostId, d.id, false).catch(() => {})
  }

  // Sheets openers
  const openRuntimeSheet = () => {
    const c = chat()
    selectedAgentId.set(c?.agentId ?? 'builtin')
    selectedModelId.set(c?.model ?? '')
    selectedProviderId.set(c?.providerId)
    selectedReasoning.set(c?.reasoningEffort ?? '')
    activeSheet.set({ kind: 'runtime' })
    agentsLoading.set(true)
    void mobile
      .agents(props.hostId, c?.projectId)
      .then((list) => {
        agentsList.set(list)
        if (!selectedAgentId() && list.length > 0) {
          const fallback = list.find((a) => !a.unavailable) ?? list[0]!
          selectedAgentId.set(fallback.id)
          if (!selectedModelId() && fallback.models[0]) {
            selectedModelId.set(fallback.models[0].id)
            selectedProviderId.set(fallback.models[0].providerId)
          }
        }
      })
      .catch((err) => kit.notice(formatErrorMessage(err, isZh()), 'danger'))
      .finally(() => agentsLoading.set(false))
  }

  const openRenameSheet = () => {
    renameDraft.set(title())
    activeSheet.set({ kind: 'rename' })
  }

  const openForkSheet = (messageId?: string) => {
    const anchor = messageId || mergedMessages().at(-1)?.id
    if (!anchor) {
      kit.notice(kit.t('暂无可分叉的消息', 'No messages to fork yet'), 'warning')
      return
    }
    forkWorktree.set(false)
    activeSheet.set({ kind: 'fork', messageId: anchor })
  }

  const openFilePreview = (opts: { path: string; lineStart?: number; lineEnd?: number }) => {
    filePreviewContent.set('')
    filePreviewError.set('')
    filePreviewRaw.set(false)
    filePreviewLoading.set(true)
    activeSheet.set({ kind: 'filePreview', ...opts })

    const workdir = chat()?.cwd ?? project()?.workspaceRoot
    void mobile
      .development(props.hostId, 'dock_fs_read', {
        workdir,
        conversationId: props.conversationId,
        path: opts.path,
      })
      .then((raw) => {
        const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : undefined
        const content = typeof rec?.content === 'string' ? rec.content : undefined
        if (content !== undefined) {
          filePreviewContent.set(content)
          return
        }
        throw new Error('FALLBACK_ATTACHMENT')
      })
      .catch(async () => {
        if (!mobile.readAttachment) {
          filePreviewError.set(kit.t('无法读取文件内容', 'Unable to read file'))
          return
        }
        try {
          const att = await mobile.readAttachment(props.hostId, {
            conversationId: props.conversationId,
            path: opts.path,
            workspaceRelative: true,
          })
          filePreviewContent.set(att.data)
        } catch (err) {
          filePreviewError.set(formatErrorMessage(err, isZh()))
        }
      })
      .finally(() => {
        filePreviewLoading.set(false)
      })
  }

  const openMemoryAttachment = (att: MessageAttachment) => {
    memoryContent.set(att.content ?? '')
    activeSheet.set({
      kind: 'memory',
      name: att.name,
      path: att.path ?? `memory://${att.name}`,
      content: att.content,
    })
    if (!att.content && att.path && mobile.readAttachment) {
      memoryLoading.set(true)
      void mobile
        .readAttachment(props.hostId, {
          conversationId: props.conversationId,
          path: att.path,
        })
        .then((res) => memoryContent.set(res.data))
        .catch((err) => kit.notice(formatErrorMessage(err, isZh()), 'danger'))
        .finally(() => memoryLoading.set(false))
    }
  }

  const handleOpenAttachment = (att: MessageAttachment) => {
    if (att.path?.startsWith('memory://')) {
      openMemoryAttachment(att)
    } else if (att.path) {
      openFilePreview({ path: att.path })
    }
  }

  // Conversation mutations
  const handleCompactContext = async () => {
    if (!mobile.compressContext || actionBusy()) return
    actionBusy.set(true)
    try {
      await mobile.compressContext(props.hostId, props.conversationId)
      compactionErrorDismissed.set(null)
      kit.feedback('confirm')
      kit.notice(kit.t('上下文已压缩', 'Context compacted'), 'success')
    } catch (err) {
      kit.notice(formatErrorMessage(err, isZh()), 'danger')
    } finally {
      actionBusy.set(false)
    }
  }

  const handleClearContext = async () => {
    if (!mobile.clearContext || actionBusy()) return
    const ok = await confirmDestructive({
      title: kit.t('清空对话上下文？', 'Clear conversation context?'),
      description: kit.t(
        '将在时间线插入清空边界，后续消息将从零上下文开始。',
        'Inserts a clear boundary so future replies start with fresh context.',
      ),
      confirmLabel: kit.t('清空', 'Clear'),
      cancelLabel: kit.t('取消', 'Cancel'),
      destructive: true,
    })
    if (!ok) return
    actionBusy.set(true)
    try {
      await mobile.clearContext(props.hostId, props.conversationId)
      kit.feedback('confirm')
      kit.notice(kit.t('上下文已清空', 'Context cleared'), 'success')
    } catch (err) {
      kit.notice(formatErrorMessage(err, isZh()), 'danger')
    } finally {
      actionBusy.set(false)
    }
  }

  const handleTogglePin = async () => {
    if (!mobile.updateConversation || actionBusy()) return
    const nextPinned = !pinned()
    actionBusy.set(true)
    try {
      await mobile.updateConversation(props.hostId, props.conversationId, { pinned: nextPinned })
      kit.feedback('confirm')
      kit.notice(nextPinned ? kit.t('已置顶对话', 'Conversation pinned') : kit.t('已取消置顶', 'Unpinned'), 'success')
      activeSheet.set(null)
    } catch (err) {
      kit.notice(formatErrorMessage(err, isZh()), 'danger')
    } finally {
      actionBusy.set(false)
    }
  }

  const handleSubmitRename = async () => {
    const nextTitle = renameDraft().trim()
    if (!nextTitle || !mobile.updateConversation || actionBusy()) return
    actionBusy.set(true)
    try {
      await mobile.updateConversation(props.hostId, props.conversationId, { title: nextTitle })
      kit.feedback('confirm')
      kit.notice(kit.t('已重命名对话', 'Conversation renamed'), 'success')
      activeSheet.set(null)
    } catch (err) {
      kit.notice(formatErrorMessage(err, isZh()), 'danger')
    } finally {
      actionBusy.set(false)
    }
  }

  const handleConfirmFork = async () => {
    const sheet = activeSheet()
    if (sheet?.kind !== 'fork' || !mobile.forkConversation || actionBusy()) return
    actionBusy.set(true)
    try {
      const res = await mobile.forkConversation(props.hostId, props.conversationId, sheet.messageId, {
        createWorktree: forkWorktree(),
      })
      kit.feedback('confirm')
      kit.notice(res.warning || kit.t('已分叉新对话', 'Forked into new conversation'), 'success')
      activeSheet.set(null)
      props.onOpenChat(props.hostId, res.id)
    } catch (err) {
      kit.notice(formatErrorMessage(err, isZh()), 'danger')
    } finally {
      actionBusy.set(false)
    }
  }

  const handleArchiveConversation = async () => {
    if (!mobile.updateConversation || actionBusy()) return
    actionBusy.set(true)
    try {
      await mobile.updateConversation(props.hostId, props.conversationId, { archived: true })
      kit.feedback('confirm')
      kit.notice(kit.t('已归档对话', 'Conversation archived'))
      activeSheet.set(null)
      props.onBack()
    } catch (err) {
      kit.notice(formatErrorMessage(err, isZh()), 'danger')
    } finally {
      actionBusy.set(false)
    }
  }

  const handleDeleteConversation = async () => {
    if (!mobile.deleteConversation || actionBusy()) return
    const ok = await confirmDestructive({
      title: kit.t('删除对话？', 'Delete conversation?'),
      description: kit.t(
        '将从电脑端永久删除该对话及消息记录，不可撤销。',
        'Permanently delete this conversation and its messages. This cannot be undone.',
      ),
      confirmLabel: kit.t('删除', 'Delete'),
      cancelLabel: kit.t('取消', 'Cancel'),
      destructive: true,
    })
    if (!ok) return
    actionBusy.set(true)
    try {
      await mobile.deleteConversation(props.hostId, props.conversationId)
      kit.feedback('confirm')
      kit.notice(kit.t('已删除对话', 'Conversation deleted'))
      activeSheet.set(null)
      props.onBack()
    } catch (err) {
      kit.notice(formatErrorMessage(err, isZh()), 'danger')
    } finally {
      actionBusy.set(false)
    }
  }

  const handleRefreshConversation = async () => {
    activeSheet.set(null)
    refreshing.set(true)
    try {
      await mobile.open(props.hostId, props.conversationId, props.anchorMessageId)
      kit.notice(kit.t('对话已刷新', 'Conversation refreshed'))
    } catch (err) {
      kit.notice(formatErrorMessage(err, isZh()), 'danger')
    } finally {
      refreshing.set(false)
    }
  }

  const handleLoadOlder = async () => {
    if (loadingOlder() || !chat()?.hasMore) return
    loadingOlder.set(true)
    try {
      await mobile.older(props.hostId, props.conversationId)
    } catch (err) {
      kit.notice(formatErrorMessage(err, isZh()), 'danger')
    } finally {
      loadingOlder.set(false)
    }
  }

  const handleCancelSubagent = (taskId: string) => {
    void mobile
      .cancelDelegation(props.hostId, props.conversationId, taskId)
      .then(() => kit.notice(kit.t('已取消子任务', 'Delegated task cancelled')))
      .catch((err) => kit.notice(formatErrorMessage(err, isZh()), 'danger'))
  }

  const handleApplyRuntime = async () => {
    const agentId = selectedAgentId()
    if (!agentId || !mobile.setRuntime || running()) return
    const agent = agentsList().find((a) => a.id === agentId)
    if (agent?.unavailable) return
    const model = selectedModelId() || agent?.models[0]?.id
    const providerId =
      selectedProviderId() ?? agent?.models.find((m) => m.id === model)?.providerId
    const reasoning = selectedReasoning() || undefined
    actionBusy.set(true)
    try {
      await mobile.setRuntime(props.hostId, props.conversationId, {
        agentId,
        model,
        providerId,
        reasoning,
      })
      kit.feedback('confirm')
      kit.notice(kit.t('已更新代理与模型', 'Agent & model updated'), 'success')
      activeSheet.set(null)
    } catch (err) {
      kit.notice(formatErrorMessage(err, isZh()), 'danger')
    } finally {
      actionBusy.set(false)
    }
  }

  const handleActionCommand = (actionId: ActionCommandId) => {
    switch (actionId) {
      case 'model':
        openRuntimeSheet()
        break
      case 'files':
        props.onOpenTools(props.hostId, props.conversationId, 'files')
        break
      case 'diff':
        props.onOpenTools(props.hostId, props.conversationId, 'diff')
        break
      case 'terminal':
        props.onOpenTools(props.hostId, props.conversationId, 'terminal')
        break
      case 'usage':
        props.onOpenUsage?.()
        break
      case 'clear':
        void handleClearContext()
        break
      default:
        break
    }
  }

  const resolvedAgentForSheet = computed(() => {
    const list = agentsList()
    return list.find((a) => a.id === selectedAgentId()) ?? list.find((a) => !a.unavailable) ?? list[0]
  })

  const showCompactionError = computed(() => {
    const err = chat()?.compactionError
    return Boolean(err && err !== compactionErrorDismissed())
  })

  const activeFilePreviewSheet = computed(() => {
    const s = activeSheet()
    return s?.kind === 'filePreview' ? s : null
  })

  const activeFileMarkdown = computed(() => {
    const s = activeFilePreviewSheet()
    const content = filePreviewContent()
    if (!s || !content) return ''
    if (isMarkdownPath(s.path) && !filePreviewRaw()) return content
    const lang = guessFenceLang(s.path)
    const fence = '`'.repeat(1 + (content.match(/`+/g) || []).reduce((m, x) => Math.max(m, x.length), 2))
    return `${fence}${lang}\n${content}\n${fence}`
  })

  const activeSelectQuoteSheet = computed(() => {
    const s = activeSheet()
    return s?.kind === 'selectQuote' ? s : null
  })

  const activePassages = computed<QuotablePassage[]>(() => {
    const s = activeSelectQuoteSheet()
    return s ? extractQuotablePassages(s.message.content || '') : []
  })

  return (
    <View
      testID="conversation-screen"
      style={{
        flex: 1,
        backgroundColor: p().bg,
      }}
    >
      {/* Top Navigation Header */}
      <Header
        testID="conv-header"
        title={title()}
        subtitle={headerSubtitle()}
        subtitleDot={subtitleDot()}
        onBack={props.onBack}
        onTitle={() => {
          const b = bot()
          if (b && props.onOpenBot) {
            props.onOpenBot(props.hostId, b.id)
          } else {
            openRuntimeSheet()
          }
        }}
        leading={
          <If
            when={bot()}
            else={<ProjectBadge name={project()?.name || setGroup()?.name || title()} size={30} />}
          >
            {(b) => (
              <BotFace
                id={b().id}
                name={b().name}
                avatar={b().avatar}
                color={b().color}
                size={32}
                paused={b().paused}
              />
            )}
          </If>
        }
        right={
          <View class="flex-row items-center gap-1.5">
            <If when={host() && host()!.status !== 'online'}>
              <ConnectionStatus status={host()!.status} compact testID="conv-status-dot" />
            </If>
            <If when={multiHost() && host()}>
              <Button
                testID="conv-device-emblem"
                accessibilityLabel={host()!.label}
                onPress={() => {
                  kit.feedback('select')
                  props.onOpenDevice?.(props.hostId)
                }}
                style={{ borderRadius: 10 }}
              >
                <DeviceEmblem
                  environmentId={host()!.environmentId}
                  allIds={allEnvIds()}
                  online={online()}
                  size={28}
                />
              </Button>
            </If>
            <HeaderActionPill>
              <IconButton
                testID="conv-more-btn"
                icon="more"
                label={kit.t('更多操作', 'More actions')}
                compact
                onPress={() => activeSheet.set({ kind: 'more' })}
              />
            </HeaderActionPill>
          </View>
        }
      />

      {/* Indeterminate Top Sync Bar */}
      <TopSyncBar active={refreshing() || loadingOlder()} testID="conv-sync-bar" />

      {/* Work Progress Strip (Todo / Plan / Goal) */}
      <WorkProgressStrip
        testID="conv-work-strip"
        todos={chat()?.todos}
        plan={chat()?.plan}
        goal={chat()?.goal}
        zh={isZh()}
        onCopyPlan={() => kit.notice(kit.t('已复制执行方案', 'Plan copied'), 'success')}
      />

      {/* Compaction Error Warning Banner */}
      <If when={showCompactionError()}>
        <View
          testID="conv-compaction-error"
          style={{
            marginHorizontal: 12 + extraPad(),
            marginTop: 6,
            paddingHorizontal: 12,
            paddingVertical: 9,
            borderRadius: 12,
            backgroundColor: p().dangerSoft,
            borderWidth: 1,
            borderColor: p().danger,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <Glyph name="warning" size={16} color={p().danger} />
          <Txt kind="meta" color={p().danger} style={{ flex: 1 }}>
            {kit.t(
              `上下文压缩失败：${chat()?.compactionError}`,
              `Context compaction failed: ${chat()?.compactionError}`,
            )}
          </Txt>
          <KivioButton
            label={kit.t('重试', 'Retry')}
            size="sm"
            variant="secondary"
            disabled={actionBusy() || running()}
            onPress={() => void handleCompactContext()}
          />
          <IconButton
            icon="close"
            label={kit.t('忽略', 'Dismiss')}
            compact
            color={p().danger}
            onPress={() => compactionErrorDismissed.set(chat()?.compactionError ?? null)}
          />
        </View>
      </If>

      {/* Live Status / Retry Banner */}
      <If when={Boolean(chat()?.statusNote || chat()?.retryStatus)}>
        <View
          testID="conv-status-note"
          style={{
            marginHorizontal: 12 + extraPad(),
            marginTop: 6,
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: 12,
            backgroundColor: chat()?.retryStatus ? p().warningSoft : p().soft,
            borderWidth: 1,
            borderColor: chat()?.retryStatus ? p().warning : p().softLine,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <RunStatusBadge status={chat()?.retryStatus ? 'waiting' : 'running'} />
          <Txt
            kind="meta"
            color={chat()?.retryStatus ? p().warning : p().accent}
            numberOfLines={2}
            style={{ flex: 1 }}
          >
            {chat()?.retryStatus
              ? kit.t(
                  `正在重试 (${chat()!.retryStatus!.attempt}/${chat()!.retryStatus!.maxRetries})：${chat()!.retryStatus!.reason}`,
                  `Retrying (${chat()!.retryStatus!.attempt}/${chat()!.retryStatus!.maxRetries}): ${chat()!.retryStatus!.reason}`,
                )
              : chat()?.statusNote}
          </Txt>
        </View>
      </If>

      {/* Unattached Header Subagents */}
      <If when={subagentsByMessage().header.length > 0}>
        <View
          testID="conv-header-subagents"
          style={{
            paddingHorizontal: 12 + extraPad(),
            paddingTop: 6,
            gap: 6,
          }}
        >
          <Each of={subagentsByMessage().header} key={(sub) => sub.id}>
            {(sub) => (
              <DelegationCard
                subagent={sub()}
                zh={isZh()}
                onOpenThread={(tid) => props.onOpenChat(props.hostId, tid)}
                onCancel={handleCancelSubagent}
              />
            )}
          </Each>
        </View>
      </If>

      {/* Main Message Timeline */}
      <View style={{ flex: 1, position: 'relative' }}>
        <If
          when={!chat() && refreshing()}
          else={
            <If
              when={mergedMessages().length > 0 || pendingList().length > 0}
              else={
                <ChatEmptyCanvas
                  bot={bot()}
                  title={title()}
                  projectName={project()?.name || setGroup()?.name}
                  runtimeLabel={runtimeLabel()}
                  canSwitchRuntime={writable() && !running()}
                  archived={archived()}
                  onOpenRuntime={openRuntimeSheet}
                  onSelectPrompt={(prompt) => {
                    if (writable()) {
                      void performSend({ text: prompt, uploads: [] })
                    } else {
                      handleChangeDraft(prompt)
                    }
                  }}
                />
              }
            >
              <Scroll
                ref={(r) => {
                  scrollRef = r
                }}
                testID="conv-timeline"
                keyboardDismissMode="interactive"
                keyboardShouldPersistTaps="handled"
                onScroll={(e) => {
                  const gapFromBottom =
                    e.contentSize.height - (e.offset.y + e.size.height)
                  const near = gapFromBottom < 84
                  if (near !== isNearBottom()) {
                    isNearBottom.set(near)
                    if (near) unseenCount.set(0)
                  }
                }}
                style={{ flex: 1 }}
                contentStyle={{
                  paddingHorizontal: extraPad(),
                  paddingTop: 10,
                  paddingBottom: 20,
                  gap: 4,
                }}
              >
                {/* Load Older Messages */}
                <If when={Boolean(chat()?.hasMore)}>
                  <View style={{ alignItems: 'center', paddingVertical: 8 }}>
                    <KivioButton
                      testID="conv-load-older"
                      label={
                        loadingOlder()
                          ? kit.t('正在加载更早的消息…', 'Loading earlier messages…')
                          : kit.t('查看更早的消息', 'Load earlier messages')
                      }
                      variant="secondary"
                      size="sm"
                      busy={loadingOlder()}
                      onPress={() => void handleLoadOlder()}
                    />
                  </View>
                </If>

                {/* Messages + Attached Compaction Dividers */}
                <Each of={mergedMessages()} key={(m) => m.id}>
                  {(msg) => {
                    const highlighted = () =>
                      Boolean(props.anchorMessageId && msg().id === props.anchorMessageId)
                    const markersAfter = () => compactionsByMessage().map.get(msg().id) ?? []
                    return (
                      <View
                        style={
                          highlighted()
                            ? {
                                backgroundColor: p().soft,
                                borderRadius: 16,
                                marginHorizontal: 6,
                                paddingVertical: 4,
                              }
                            : undefined
                        }
                      >
                        <If
                          when={msg().role === 'user'}
                          else={
                            <AssistantMessageCard
                              message={msg()}
                              subagents={subagentsByMessage().map.get(msg().id)}
                              zh={isZh()}
                              onOpenFile={(path, lineStart, lineEnd) =>
                                openFilePreview({ path, lineStart, lineEnd })
                              }
                              onOpenUrl={(url) => void openUrl(url)}
                              onOpenDiff={(diffId) =>
                                props.onOpenTools(props.hostId, props.conversationId, 'diff', {
                                  diffId,
                                })
                              }
                              onOpenThread={(tid) => props.onOpenChat(props.hostId, tid)}
                              onCancelSubagent={handleCancelSubagent}
                              onOpenArtifact={(art: Artifact) => {
                                if (art.path) openFilePreview({ path: art.path })
                              }}
                              onSendPrompt={(prompt) => void performSend({ text: prompt, uploads: [] })}
                              onCopy={() => kit.notice(kit.t('已复制回复', 'Reply copied'), 'success')}
                              onQuote={(q) => {
                                quotedText.set(q)
                                kit.notice(kit.t('已引用到输入框', 'Quoted into composer'))
                              }}
                              onSelectPassages={(m) => activeSheet.set({ kind: 'selectQuote', message: m })}
                              onFork={(msgId) => openForkSheet(msgId)}
                              onCodeCopied={() => kit.notice(kit.t('已复制代码', 'Code copied'), 'success')}
                            />
                          }
                        >
                          <UserMessageCard
                            message={msg()}
                            delivery={deliveryForMessage(msg())}
                            zh={isZh()}
                            onOpenFile={(path, lineStart, lineEnd) =>
                              openFilePreview({ path, lineStart, lineEnd })
                            }
                            onOpenConversation={(targetId) => props.onOpenChat(props.hostId, targetId)}
                            onOpenAttachment={handleOpenAttachment}
                            onReconcileDelivery={handleReconcileDelivery}
                            onRestoreDelivery={handleRestoreDelivery}
                            onDismissDelivery={handleDismissDelivery}
                            onLongPress={(m) => activeSheet.set({ kind: 'actions', message: m })}
                          />
                        </If>

                        <Each of={markersAfter()} key={(cm) => cm.id}>
                          {(cm) => <CompactionDivider marker={cm()} zh={isZh()} />}
                        </Each>
                      </View>
                    )
                  }}
                </Each>

                {/* Orphan Compaction Dividers */}
                <Each of={compactionsByMessage().orphan} key={(cm) => cm.id}>
                  {(cm) => <CompactionDivider marker={cm()} zh={isZh()} />}
                </Each>

                {/* Inline Pending Approvals & Multi-Choice Questions */}
                <Each of={pendingList()} key={(item) => item.interactionId}>
                  {(pending) => {
                    const isFocused = () =>
                      Boolean(
                        focusedInteractionId() &&
                          pending().interactionId === focusedInteractionId(),
                      )
                    return (
                      <View
                        style={
                          isFocused()
                            ? {
                                backgroundColor: p().soft,
                                borderRadius: 24,
                                marginHorizontal: 4,
                              }
                            : undefined
                        }
                      >
                        <If
                          when={pending().kind === 'input'}
                          else={
                            <ApprovalCard
                              pending={pending()}
                              cwd={chat()?.cwd}
                              hostLabel={host()?.label}
                              disabled={!online()}
                              zh={isZh()}
                              onAnswer={(approved) => handleAnswerPending(pending(), approved)}
                            />
                          }
                        >
                          <QuestionCard
                            pending={pending()}
                            hostLabel={host()?.label}
                            disabled={!online()}
                            zh={isZh()}
                            onAnswer={(answers) => handleAnswerPending(pending(), answers)}
                          />
                        </If>
                      </View>
                    )
                  }}
                </Each>
              </Scroll>
            </If>
          }
        >
          <ChatSkeleton testID="conv-skeleton" />
        </If>

        {/* Jump-to-Latest Floating Pill */}
        <If when={!isNearBottom() && mergedMessages().length > 0}>
          <View
            style={{
              position: 'absolute',
              bottom: 12,
              left: 0,
              right: 0,
              alignItems: 'center',
              pointerEvents: 'box-none',
            }}
          >
            <Button
              testID="conv-jump-latest"
              accessibilityLabel={kit.t('回到最新', 'Jump to latest')}
              onPress={() => {
                kit.feedback('select')
                scrollRef?.scrollToEnd({ animated: true })
                isNearBottom.set(true)
                unseenCount.set(0)
              }}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                height: 36,
                paddingHorizontal: 14,
                borderRadius: 999,
                backgroundColor: p().elevated,
                borderWidth: 1,
                borderColor: p().border,
                boxShadow: `0 4px 14px ${p().shadowStrong}`,
              }}
            >
              <Glyph name="arrowDown" size={14} color={p().text} />
              <Txt kind="meta" color={p().text} weight="600">
                {unseenCount() > 0
                  ? kit.t(`回到最新 · ${unseenCount()} 条新消息`, `Jump to latest · ${unseenCount()} new`)
                  : kit.t('回到最新', 'Jump to latest')}
              </Txt>
            </Button>
          </View>
        </If>
      </View>

      {/* Bottom AI Composer */}
      <If
        when={!archived()}
        else={
          <View
            style={{
              paddingHorizontal: 20,
              paddingTop: 12,
              paddingBottom: 12 + safeArea().bottom,
              borderTopWidth: 1,
              borderColor: p().border,
              backgroundColor: p().surface,
              alignItems: 'center',
            }}
          >
            <Txt kind="meta" color={p().muted}>
              {kit.t('该对话已归档（只读）', 'This conversation is archived (read-only)')}
            </Txt>
          </View>
        }
      >
        <View
          style={{
            paddingHorizontal: extraPad(),
            paddingBottom: safeArea().bottom + keyboardFrame().height,
            backgroundColor: p().bg,
          }}
        >
          <AiComposer
            testID="conv-composer"
            value={draftText()}
            uploads={uploads()}
            quotedText={quotedText()}
            running={running()}
            busy={stopping()}
            disabled={!host()}
            canStop={Boolean(host()?.canStop)}
            canQueueWhileRunning={true}
            canDock={Boolean(online())}
            canTerminal={Boolean(online() && host()?.full && host()?.writable)}
            canUpload={Boolean(host()?.capabilities?.attachmentUploads !== false)}
            canUsage={Boolean(props.onOpenUsage)}
            hasMessages={mergedMessages().length > 0}
            runtimeLabel={runtimeLabel()}
            queuedFollowUps={queuedForComposer()}
            skills={skillsList()}
            externalCommands={externalCmds()}
            bots={host()?.bots ?? []}
            currentBotId={bot()?.id}
            threads={host()?.threads ?? []}
            currentThreadId={props.conversationId}
            projects={host()?.projects ?? []}
            plugins={pluginsList()}
            files={searchedFiles()}
            zh={isZh()}
            onChangeText={handleChangeDraft}
            onSend={(payload) => void performSend(payload)}
            onQueueFollowUp={handleQueueFollowUp}
            onStop={() => void handleStopRun()}
            onInterruptAndSend={(item) => void handleInterruptAndSend(item)}
            onEditQueued={handleEditQueued}
            onMoveQueued={(itemId, dir) =>
              mobile.reorderFollowUp(props.hostId, props.conversationId, itemId, dir)
            }
            onRemoveQueued={(itemId) =>
              mobile.removeFollowUp(props.hostId, props.conversationId, itemId)
            }
            onOpenQueueSheet={() => activeSheet.set({ kind: 'queue' })}
            onClearQuote={() => quotedText.set('')}
            onAddUploads={handleAddUploads}
            onRemoveUpload={handleRemoveUpload}
            onActionCommand={handleActionCommand}
            onOpenRuntimePicker={openRuntimeSheet}
            onMentionQueryChange={handleMentionQueryChange}
          />
        </View>
      </If>

      {/* ─── Sheet 1: More / Info Sheet ────────────────────────────────────── */}
      <KivioSheet
        testID="conv-more-sheet"
        open={activeSheet()?.kind === 'more'}
        onClose={() => activeSheet.set(null)}
        title={title()}
        subtitle={host()?.label}
        detents={['large']}
        defaultDetent="large"
      >
        {/* Session Summary + Context Usage */}
        <SurfaceCard padded style={{ gap: 10 }}>
          <View class="flex-row items-center justify-between gap-2">
            <Txt kind="label" weight="600">
              {kit.t('会话信息', 'Session info')}
            </Txt>
            <RunStatusBadge status={running() ? 'running' : archived() ? 'aborted' : 'completed'} />
          </View>
          <View style={{ gap: 4 }}>
            <Txt kind="meta" color={p().secondary}>
              {`${kit.t('代理与模型', 'Runtime')}: ${runtimeLabel()}`}
            </Txt>
            <If when={Boolean(chat()?.cwd)}>
              <Txt kind="mono" color={p().muted} numberOfLines={2}>
                {chat()!.cwd}
              </Txt>
            </If>
          </View>
        </SurfaceCard>

        <If when={chat()?.contextUsage}>
          {(usage) => (
            <ContextUsageCard
              testID="more-context-usage"
              usage={usage()}
              compacting={chat()?.compacting}
              compactionError={chat()?.compactionError}
              busy={actionBusy() || running()}
              zh={isZh()}
              onCompact={() => void handleCompactContext()}
              onClear={() => void handleClearContext()}
            />
          )}
        </If>

        {/* Bot Profile Link */}
        <If when={Boolean(bot() && props.onOpenBot)}>
          <SurfaceCard>
            <Row
              testID="more-action-bot-profile"
              title={kit.t(`查看 ${bot()!.name} 主页`, `Open ${bot()!.name} profile`)}
              subtitle={kit.t('事项、记忆与实时页面', 'Items, MEMORY.md, and live pages')}
              leading={
                <BotFace
                  id={bot()!.id}
                  name={bot()!.name}
                  avatar={bot()!.avatar}
                  color={bot()!.color}
                  size={28}
                />
              }
              hideBorder
              onPress={() => {
                activeSheet.set(null)
                props.onOpenBot?.(props.hostId, bot()!.id)
              }}
            />
          </SurfaceCard>
        </If>

        {/* Workspace Tools */}
        <Section title={kit.t('工作区工具', 'Workspace tools')} />
        <SurfaceCard>
          <Row
            testID="more-tool-files"
            icon="folder"
            title={kit.t('项目文件', 'Project files')}
            subtitle={kit.t('浏览目录、搜索与阅读代码', 'Browse directories, search & read code')}
            onPress={() => {
              activeSheet.set(null)
              props.onOpenTools(props.hostId, props.conversationId, 'files')
            }}
          />
          <Row
            testID="more-tool-diff"
            icon="gitDiff"
            title={kit.t('当前改动', 'Current changes')}
            subtitle={kit.t('工作区 Diff、提交历史与分支', 'Working tree diff, commits & branches')}
            onPress={() => {
              activeSheet.set(null)
              props.onOpenTools(props.hostId, props.conversationId, 'diff')
            }}
          />
          <Row
            testID="more-tool-output"
            icon="fileCode"
            title={kit.t('只读输出', 'Tool output')}
            subtitle={kit.t('查看本对话所有工具执行日志', 'Inspect all tool call logs in this thread')}
            onPress={() => {
              activeSheet.set(null)
              props.onOpenTools(props.hostId, props.conversationId, 'output')
            }}
          />
          <Row
            testID="more-tool-terminal"
            icon="terminal"
            title={kit.t('交互终端', 'Interactive terminal')}
            subtitle={kit.t('原生 VT100/ANSI 终端会话', 'Native VT100/ANSI terminal session')}
            disabled={!online() || !host()?.full}
            onPress={() => {
              activeSheet.set(null)
              props.onOpenTools(props.hostId, props.conversationId, 'terminal')
            }}
          />
          <Row
            testID="more-tool-preview"
            icon="globe"
            title={kit.t('开发预览', 'Project preview')}
            disabled={!online() || !host()?.full}
            hideBorder
            onPress={() => {
              activeSheet.set(null)
              props.onOpenTools(props.hostId, props.conversationId, 'preview')
            }}
          />
        </SurfaceCard>

        {/* Conversation Actions */}
        <Section title={kit.t('对话操作', 'Conversation actions')} />
        <SurfaceCard>
          <Row
            testID="more-action-runtime"
            icon="sliders"
            title={kit.t('切换代理与模型', 'Switch agent & model')}
            subtitle={runtimeLabel()}
            disabled={!writable()}
            onPress={openRuntimeSheet}
          />
          <Row
            testID="more-action-rename"
            icon="edit"
            title={kit.t('重命名对话', 'Rename conversation')}
            disabled={!writable()}
            onPress={openRenameSheet}
          />
          <Row
            testID="more-action-pin"
            icon="pin"
            title={pinned() ? kit.t('取消置顶', 'Unpin conversation') : kit.t('置顶对话', 'Pin conversation')}
            disabled={!writable() || actionBusy()}
            onPress={() => void handleTogglePin()}
          />
          <Row
            testID="more-action-fork"
            icon="gitBranch"
            title={kit.t('分叉新对话', 'Fork conversation')}
            subtitle={kit.t('复制当前上下文开启独立分支', 'Branch history into a new thread')}
            disabled={!writable() || mergedMessages().length === 0}
            onPress={() => openForkSheet()}
          />
          <Row
            testID="more-action-refresh"
            icon="refresh"
            title={kit.t('刷新对话', 'Refresh conversation')}
            onPress={() => void handleRefreshConversation()}
          />
          <If when={!bot()}>
            <Row
              testID="more-action-archive"
              icon="archive"
              title={kit.t('归档对话', 'Archive conversation')}
              disabled={!writable() || actionBusy()}
              onPress={() => void handleArchiveConversation()}
            />
            <Row
              testID="more-action-delete"
              icon="trash"
              iconColor={p().danger}
              title={kit.t('删除对话', 'Delete conversation')}
              disabled={!writable() || actionBusy()}
              hideBorder
              onPress={() => void handleDeleteConversation()}
            />
          </If>
        </SurfaceCard>
      </KivioSheet>

      {/* ─── Sheet 2: RuntimePickerSheet ───────────────────────────────────── */}
      <KivioSheet
        testID="conv-runtime-sheet"
        open={activeSheet()?.kind === 'runtime'}
        onClose={() => activeSheet.set(null)}
        title={kit.t('切换代理与模型', 'Switch agent & model')}
        detents={['large']}
        defaultDetent="large"
        footer={
          <KivioButton
            testID="runtime-apply-btn"
            label={kit.t('应用设置', 'Apply changes')}
            fullWidth
            busy={actionBusy()}
            disabled={running() || agentsLoading() || !resolvedAgentForSheet() || Boolean(resolvedAgentForSheet()?.unavailable)}
            onPress={() => void handleApplyRuntime()}
          />
        }
      >
        <If when={running()}>
          <View style={{ padding: 10, borderRadius: 12, backgroundColor: p().warningSoft }}>
            <Txt kind="meta" color={p().warning}>
              {kit.t(
                '当前对话正在生成回复，请等待完成或停止后再切换代理与模型。',
                'Wait for the active turn to finish or stop it before switching agent or model.',
              )}
            </Txt>
          </View>
        </If>

        <If when={!running() && Boolean(chat()?.runtimeLocked)}>
          <View style={{ padding: 10, borderRadius: 12, backgroundColor: p().surface }}>
            <Txt kind="meta" color={p().secondary}>
              {kit.t(
                '此对话已绑定当前代理，可调整模型或思考强度；如需更换代理请新建对话。',
                'This thread is bound to its current agent. Switch model/effort here, or start a new chat to change agents.',
              )}
            </Txt>
          </View>
        </If>

        <If when={agentsLoading()}>
          <LoadingView label={kit.t('正在读取可用代理…', 'Loading available agents…')} />
        </If>

        <If when={!agentsLoading() && agentsList().length > 0}>
          <View style={{ gap: 8 }}>
            <Txt kind="meta" weight="600" color={p().secondary}>
              {kit.t('选择代理', 'Agent')}
            </Txt>
            <Scroll horizontal scrollbar={false} contentStyle={{ flexDirection: 'row', gap: 8 }}>
              <Each of={agentsList()} key={(a) => a.id}>
                {(agent) => {
                  const active = () => resolvedAgentForSheet()?.id === agent().id
                  const lockedOut = () =>
                    Boolean(chat()?.runtimeLocked && agent().id !== (chat()?.agentId ?? 'builtin'))
                  return (
                    <FilterPill
                      testID={`runtime-agent-${agent().id}`}
                      label={agent().unavailable ? `${agent().name} (${kit.t('不可用', 'Unavailable')})` : agent().name}
                      active={active()}
                      onPress={() => {
                        if (running() || lockedOut() || agent().unavailable) return
                        selectedAgentId.set(agent().id)
                        const firstModel = agent().models[0]
                        selectedModelId.set(firstModel?.id ?? '')
                        selectedProviderId.set(firstModel?.providerId)
                      }}
                    />
                  )
                }}
              </Each>
            </Scroll>
          </View>

          <View style={{ gap: 8 }}>
            <Txt kind="meta" weight="600" color={p().secondary}>
              {kit.t('思考强度', 'Reasoning effort')}
            </Txt>
            <Scroll horizontal scrollbar={false} contentStyle={{ flexDirection: 'row', gap: 8 }}>
              <Each of={REASONING_LEVELS} key={(lvl) => lvl.id || 'default'}>
                {(lvl) => (
                  <FilterPill
                    testID={`runtime-effort-${lvl().id || 'default'}`}
                    label={kit.t(lvl().zh, lvl().en)}
                    active={selectedReasoning() === lvl().id}
                    onPress={() => {
                      if (!running()) selectedReasoning.set(lvl().id)
                    }}
                  />
                )}
              </Each>
            </Scroll>
          </View>

          <If when={Boolean(resolvedAgentForSheet()?.models.length)}>
            <View style={{ gap: 6 }}>
              <Txt kind="meta" weight="600" color={p().secondary}>
                {kit.t('选择模型', 'Model')}
              </Txt>
              <SurfaceCard>
                <Each of={resolvedAgentForSheet()?.models ?? []} key={(m) => m.id}>
                  {(m, idx) => {
                    const active = () =>
                      (selectedModelId() || resolvedAgentForSheet()?.models[0]?.id) === m().id
                    return (
                      <Row
                        testID={`runtime-model-${m().id}`}
                        title={m().name}
                        subtitle={m().providerName || m().id}
                        selected={active()}
                        disabled={running()}
                        chevron={false}
                        hideBorder={idx() === (resolvedAgentForSheet()?.models.length ?? 1) - 1}
                        right={active() ? <Glyph name="check" size={16} color={p().accent} /> : undefined}
                        onPress={() => {
                          selectedModelId.set(m().id)
                          selectedProviderId.set(m().providerId)
                        }}
                      />
                    )
                  }}
                </Each>
              </SurfaceCard>
            </View>
          </If>
        </If>
      </KivioSheet>

      {/* ─── Sheet 3: RenameSheet ──────────────────────────────────────────── */}
      <KivioSheet
        testID="conv-rename-sheet"
        open={activeSheet()?.kind === 'rename'}
        onClose={() => activeSheet.set(null)}
        title={kit.t('重命名对话', 'Rename conversation')}
        footer={
          <KivioButton
            testID="rename-save-btn"
            label={kit.t('保存标题', 'Save title')}
            fullWidth
            busy={actionBusy()}
            disabled={!renameDraft().trim() || renameDraft().trim() === title().trim()}
            onPress={() => void handleSubmitRename()}
          />
        }
      >
        <Field
          testID="rename-input"
          label={kit.t('对话标题', 'Conversation title')}
          value={renameDraft()}
          onChange={(v) => renameDraft.set(v)}
          placeholder={kit.t('输入新标题', 'Enter a new title')}
          autoFocus
          onSubmit={() => void handleSubmitRename()}
        />
      </KivioSheet>

      {/* ─── Sheet 4: ForkSheet ────────────────────────────────────────────── */}
      <KivioSheet
        testID="conv-fork-sheet"
        open={activeSheet()?.kind === 'fork'}
        onClose={() => activeSheet.set(null)}
        title={kit.t('分叉新对话', 'Fork conversation')}
        footer={
          <KivioButton
            testID="fork-confirm-btn"
            label={
              forkWorktree()
                ? kit.t('创建 Worktree 并分叉', 'Fork with worktree')
                : kit.t('立即分叉', 'Fork now')
            }
            icon="gitBranch"
            fullWidth
            busy={actionBusy()}
            onPress={() => void handleConfirmFork()}
          />
        }
      >
        <Txt kind="meta" color={p().secondary} style={{ lineHeight: 20 }}>
          {kit.t(
            '复制截至当前节点的消息历史到一条新对话，原对话保持不变。',
            'Copies history up to this message into a brand-new conversation without modifying the original thread.',
          )}
        </Txt>
        <SurfaceCard>
          <ToggleRow
            testID="fork-worktree-toggle"
            icon="gitBranch"
            title={kit.t('创建独立 Git Worktree', 'Create isolated Git worktree')}
            subtitle={kit.t(
              '分配独立分支与工作目录，便于并行修改代码',
              'Allocate a dedicated Git branch and directory for parallel edits',
            )}
            checked={forkWorktree()}
            onChange={(v) => forkWorktree.set(v)}
            hideBorder
          />
        </SurfaceCard>
      </KivioSheet>

      {/* ─── Sheet 5: FollowUpQueueSheet ───────────────────────────────────── */}
      <KivioSheet
        testID="conv-queue-sheet"
        open={activeSheet()?.kind === 'queue'}
        onClose={() => activeSheet.set(null)}
        title={kit.t('待发队列', 'Queued follow-ups')}
        subtitle={kit.t(`${queuedForComposer().length} 条等待发送`, `${queuedForComposer().length} queued`)}
      >
        <Txt kind="meta" color={p().muted}>
          {pendingList().length > 0
            ? kit.t(
                '当前有待处理的确认或提问，完成后将按顺序自动发送。',
                'Waiting on the prompt above; messages will send in order once resolved.',
              )
            : kit.t(
                '当前回复完成后将按顺序自动发出，也可以立即打断并发送首条。',
                'Messages send in order after the active turn finishes, or interrupt to send now.',
              )}
        </Txt>

        <If when={queuedForComposer().length > 0 && running() && Boolean(host()?.canStop)}>
          <KivioButton
            testID="queue-interrupt-btn"
            label={kit.t('停止本轮并立即发送首条', 'Stop turn & send first now')}
            fullWidth
            busy={stopping()}
            onPress={() => {
              activeSheet.set(null)
              void handleInterruptAndSend(queuedForComposer()[0])
            }}
          />
        </If>

        <If
          when={queuedForComposer().length > 0}
          else={
            <EmptyState
              icon="spark"
              title={kit.t('队列为空', 'Queue is empty')}
            />
          }
        >
          <Each of={queuedForComposer()} key={(q) => q.id}>
            {(entry, idx) => (
              <SurfaceCard padded style={{ gap: 8 }}>
                <View class="flex-row items-center justify-between gap-2">
                  <Badge label={kit.t(`第 ${idx() + 1} 条`, `#${idx() + 1}`)} tone="accent" />
                  <View class="flex-row items-center gap-1">
                    <If when={idx() > 0}>
                      <IconButton
                        icon="chevronUp"
                        label={kit.t('上移', 'Move up')}
                        compact
                        onPress={() =>
                          mobile.reorderFollowUp(props.hostId, props.conversationId, entry().id, 'up')
                        }
                      />
                    </If>
                    <If when={idx() < queuedForComposer().length - 1}>
                      <IconButton
                        icon="chevronDown"
                        label={kit.t('下移', 'Move down')}
                        compact
                        onPress={() =>
                          mobile.reorderFollowUp(props.hostId, props.conversationId, entry().id, 'down')
                        }
                      />
                    </If>
                    <IconButton
                      icon="edit"
                      label={kit.t('编辑', 'Edit')}
                      compact
                      onPress={() => handleEditQueued(entry())}
                    />
                    <IconButton
                      icon="close"
                      label={kit.t('移除', 'Remove')}
                      compact
                      color={p().danger}
                      onPress={() =>
                        mobile.removeFollowUp(props.hostId, props.conversationId, entry().id)
                      }
                    />
                  </View>
                </View>
                <Txt kind="body" numberOfLines={4} style={{ fontSize: 14.5 }}>
                  {entry().text || kit.t(`${entry().uploads.length} 个附件`, `${entry().uploads.length} attachments`)}
                </Txt>
              </SurfaceCard>
            )}
          </Each>
        </If>
      </KivioSheet>

      {/* ─── Sheet 6: MessageActionsSheet ──────────────────────────────────── */}
      <KivioSheet
        testID="conv-msg-actions-sheet"
        open={activeSheet()?.kind === 'actions'}
        onClose={() => activeSheet.set(null)}
        title={
          activeSheet()?.kind === 'actions' && (activeSheet() as { kind: 'actions'; message: Message }).message.role === 'user'
            ? kit.t('你的消息', 'Your message')
            : kit.t('回复操作', 'Reply actions')
        }
      >
        <If when={activeSheet()?.kind === 'actions' ? (activeSheet() as { kind: 'actions'; message: Message }).message : undefined}>
          {(msg) => (
            <SurfaceCard>
              <Row
                icon="copy"
                title={kit.t('复制全文', 'Copy full text')}
                onPress={() => {
                  void Clipboard.writeText(msg().content)
                  kit.notice(kit.t('已复制全文', 'Message copied'), 'success')
                  activeSheet.set(null)
                }}
              />
              <Row
                icon="fileCode"
                title={kit.t('分段与代码块引用', 'Select passages & code blocks')}
                onPress={() => activeSheet.set({ kind: 'selectQuote', message: msg() })}
              />
              <If when={!archived()}>
                <Row
                  icon="compose"
                  title={kit.t('引用追问', 'Quote into composer')}
                  onPress={() => {
                    quotedText.set(formatQuotedMarkdown(msg().content))
                    activeSheet.set(null)
                  }}
                />
                <If when={msg().role === 'user'}>
                  <Row
                    icon="refresh"
                    title={kit.t('重新填入输入框', 'Put back into composer')}
                    onPress={() => {
                      handleChangeDraft(msg().content)
                      activeSheet.set(null)
                    }}
                  />
                </If>
              </If>
              <Row
                icon="gitBranch"
                title={kit.t('从此处分叉新对话', 'Fork conversation from here')}
                hideBorder
                onPress={() => openForkSheet(msg().id)}
              />
            </SurfaceCard>
          )}
        </If>
      </KivioSheet>

      {/* ─── Sheet 7: SelectQuoteSheet ─────────────────────────────────────── */}
      <KivioSheet
        testID="conv-quote-sheet"
        open={activeSheet()?.kind === 'selectQuote'}
        onClose={() => activeSheet.set(null)}
        title={kit.t('选段与代码块引用', 'Select passage or code block')}
        detents={['large']}
        defaultDetent="large"
      >
        <If when={activeSelectQuoteSheet()}>
          {(sheet) => (
            <View style={{ gap: 10 }}>
              <View class="flex-row items-center justify-end gap-2">
                <KivioButton
                  size="sm"
                  variant="secondary"
                  icon="copy"
                  label={kit.t('复制全文', 'Copy all')}
                  onPress={() => {
                    void Clipboard.writeText(sheet().message.content)
                    kit.notice(kit.t('已复制全文', 'Copied full text'), 'success')
                    activeSheet.set(null)
                  }}
                />
                <If when={!archived()}>
                  <KivioButton
                    size="sm"
                    variant="primary"
                    label={kit.t('引用全文', 'Quote all')}
                    onPress={() => {
                      quotedText.set(formatQuotedMarkdown(sheet().message.content))
                      kit.notice(kit.t('已引用到输入框', 'Quoted into composer'))
                      activeSheet.set(null)
                    }}
                  />
                </If>
              </View>

              <Each of={activePassages()} key={(ps) => ps.id}>
                {(ps, idx) => (
                  <SurfaceCard padded style={{ gap: 8 }}>
                    <View class="flex-row items-center justify-between gap-2">
                      <Badge
                        label={
                          ps().kind === 'code'
                            ? ps().label
                              ? `${kit.t('代码', 'Code')} · ${ps().label}`
                              : kit.t('代码块', 'Code block')
                            : kit.t(`段落 ${idx() + 1}`, `Passage ${idx() + 1}`)
                        }
                        tone={ps().kind === 'code' ? 'indigo' : 'neutral'}
                      />
                      <View class="flex-row items-center gap-1.5">
                        <KivioButton
                          size="sm"
                          variant="plain"
                          label={kit.t('复制', 'Copy')}
                          onPress={() => {
                            void Clipboard.writeText(ps().text)
                            kit.notice(kit.t('已复制片段', 'Passage copied'), 'success')
                          }}
                        />
                        <If when={!archived()}>
                          <KivioButton
                            size="sm"
                            variant="secondary"
                            label={kit.t('引用', 'Quote')}
                            onPress={() => {
                              quotedText.set(formatQuotedMarkdown(ps().text))
                              kit.notice(kit.t('已引用到输入框', 'Quoted into composer'))
                              activeSheet.set(null)
                            }}
                          />
                        </If>
                      </View>
                    </View>
                    <Txt
                      kind={ps().kind === 'code' ? 'mono' : 'body'}
                      color={p().secondary}
                      numberOfLines={6}
                      selectable
                    >
                      {ps().text}
                    </Txt>
                  </SurfaceCard>
                )}
              </Each>
            </View>
          )}
        </If>
      </KivioSheet>

      {/* ─── Sheet 8: FilePreviewSheet ─────────────────────────────────────── */}
      <KivioSheet
        testID="conv-file-preview-sheet"
        open={activeSheet()?.kind === 'filePreview'}
        onClose={() => activeSheet.set(null)}
        title={activeFilePreviewSheet()?.path.split('/').pop() || kit.t('文件预览', 'File preview')}
        subtitle={
          activeFilePreviewSheet()
            ? activeFilePreviewSheet()!.lineStart
              ? `${activeFilePreviewSheet()!.path}:L${activeFilePreviewSheet()!.lineStart}${
                  activeFilePreviewSheet()!.lineEnd ? `-L${activeFilePreviewSheet()!.lineEnd}` : ''
                }`
              : activeFilePreviewSheet()!.path
            : undefined
        }
        detents={['large']}
        defaultDetent="large"
        footer={
          <If when={activeFilePreviewSheet()}>
            {(fp) => (
              <View class="flex-row items-center gap-2">
                <KivioButton
                  size="sm"
                  variant="secondary"
                  icon="copy"
                  label={kit.t('复制内容', 'Copy')}
                  disabled={!filePreviewContent()}
                  onPress={() => {
                    void Clipboard.writeText(filePreviewContent())
                    kit.notice(kit.t('已复制文件内容', 'File content copied'), 'success')
                  }}
                />
                <If when={!archived()}>
                  <KivioButton
                    size="sm"
                    variant="secondary"
                    label={kit.t('引用', 'Quote')}
                    disabled={!filePreviewContent()}
                    onPress={() => {
                      const lang = guessFenceLang(fp().path)
                      quotedText.set(
                        formatCodeQuote(fp().path, filePreviewContent(), fp().lineStart ?? 1, lang),
                      )
                      activeSheet.set(null)
                    }}
                  />
                </If>
                <View style={{ flex: 1 }} />
                <KivioButton
                  size="sm"
                  variant="primary"
                  label={kit.t('在文件中打开', 'Open in Files')}
                  onPress={() => {
                    const targetPath = fp().path
                    activeSheet.set(null)
                    props.onOpenTools(props.hostId, props.conversationId, 'files', {
                      initialPath: targetPath,
                    })
                  }}
                />
              </View>
            )}
          </If>
        }
      >
        <If when={activeFilePreviewSheet() && isMarkdownPath(activeFilePreviewSheet()!.path)}>
          <View class="flex-row items-center justify-end">
            <FilterPill
              label={filePreviewRaw() ? kit.t('切换渲染视图', 'Show rendered') : kit.t('查看源码', 'Show raw')}
              active={filePreviewRaw()}
              onPress={() => filePreviewRaw.update((v) => !v)}
            />
          </View>
        </If>

        <If when={filePreviewLoading()}>
          <LoadingView label={kit.t('正在读取文件…', 'Loading file…')} />
        </If>

        <If when={!filePreviewLoading() && Boolean(filePreviewError())}>
          <EmptyState icon="warning" title={filePreviewError()} />
        </If>

        <If when={!filePreviewLoading() && !filePreviewError() && Boolean(activeFileMarkdown())}>
          <TextView
            markdown={activeFileMarkdown()}
            options={{ math: true, alerts: true, links: true }}
            selectable
            codeBlockActions={[{ id: 'copy' }]}
          />
        </If>
      </KivioSheet>

      {/* ─── Sheet 9: MemoryAttachmentSheet ────────────────────────────────── */}
      <KivioSheet
        testID="conv-memory-sheet"
        open={activeSheet()?.kind === 'memory'}
        onClose={() => activeSheet.set(null)}
        title={
          activeSheet()?.kind === 'memory'
            ? (activeSheet() as { kind: 'memory'; name: string }).name
            : kit.t('记忆附件', 'Memory attachment')
        }
        subtitle={
          activeSheet()?.kind === 'memory'
            ? (activeSheet() as { kind: 'memory'; path: string }).path
            : undefined
        }
        detents={['medium', 'large']}
        footer={
          <View class="flex-row items-center justify-end gap-2">
            <KivioButton
              size="sm"
              variant="secondary"
              icon="copy"
              label={kit.t('复制', 'Copy')}
              disabled={!memoryContent()}
              onPress={() => {
                void Clipboard.writeText(memoryContent())
                kit.notice(kit.t('已复制内容', 'Copied'), 'success')
              }}
            />
            <If when={!archived()}>
              <KivioButton
                size="sm"
                variant="primary"
                label={kit.t('引用到对话', 'Quote')}
                disabled={!memoryContent()}
                onPress={() => {
                  quotedText.set(formatQuotedMarkdown(memoryContent()))
                  activeSheet.set(null)
                }}
              />
            </If>
          </View>
        }
      >
        <If when={memoryLoading()}>
          <LoadingView label={kit.t('正在读取记忆内容…', 'Loading memory…')} />
        </If>
        <If when={!memoryLoading() && Boolean(memoryContent())}>
          <TextView
            markdown={memoryContent()}
            options={{ math: true, alerts: true, links: true }}
            selectable
            codeBlockActions={[{ id: 'copy' }]}
          />
        </If>
      </KivioSheet>
    </View>
  )
}

// ---------------------------------------------------------------------------
// Headless Test Harness Bootstrapper (active ONLY when `__kivio_screen_test__` is set in Storage)
// ---------------------------------------------------------------------------

void Storage.getItem('__kivio_screen_test__')
  .then((raw) => {
    if (!raw || !raw.startsWith('conversation')) return
    const params = raw.split(':')
    const hostId = params[1] || DEMO_HOST_MAC
    const initialConvId = params[2] || DEMO_CONV_MAIN
    enterDemoMode()

    function ConversationTestHarness() {
      const currentHost = signal(hostId)
      const currentConv = signal(initialConvId)
      const lastEvent = signal('ready')
      return (
        <KivioProvider initialLocale="zh" disableStorage>
          <View style={{ flex: 1 }}>
            <Text testID="harness-event" style={{ fontSize: 10, height: 14 }}>
              {`EVENT:${lastEvent()}`}
            </Text>
            <ConversationScreen
              hostId={currentHost()}
              conversationId={currentConv()}
              onBack={() => lastEvent.set('back')}
              onOpenChat={(h, cid) => {
                currentHost.set(h)
                currentConv.set(cid)
                lastEvent.set(`openChat:${cid}`)
              }}
              onOpenTools={(_h, _cid, mode, opts) => {
                lastEvent.set(`openTools:${mode}:${opts?.diffId ?? opts?.initialPath ?? ''}`)
              }}
              onOpenBot={(_h, botId) => lastEvent.set(`openBot:${botId}`)}
              onOpenDevice={(h) => lastEvent.set(`openDevice:${h}`)}
              onOpenUsage={() => lastEvent.set('openUsage')}
            />
          </View>
        </KivioProvider>
      )
    }

    mount(ConversationTestHarness)
  })
  .catch(() => {})
