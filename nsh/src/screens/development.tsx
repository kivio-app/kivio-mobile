// DevelopmentScreen — Workspace Files, Diff / Commits / Branches, Tool Output, Native Terminal & Project Preview.
import {
  Clipboard,
  Image,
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
} from 'nsh'
import { Button, Input, type TerminalRef } from 'nsh/base'
import {
  FileExplorerView,
  NativeTerminalView,
  UnifiedDiffViewer,
} from '../../packages/kivio-ai-chat'
import {
  Badge,
  EmptyState,
  Field,
  Glyph,
  Header,
  HeaderActionPill,
  IconButton,
  KivioButton,
  KivioProvider,
  LoadingView,
  Row,
  RunStatusBadge,
  Segments,
  SkeletonCode,
  SurfaceCard,
  TopSyncBar,
  Txt,
  confirmDestructive,
  useKivioKit,
} from '../../packages/kivio-ui'
import {
  DEMO_CONV_MAIN,
  DEMO_HOST_MAC,
  enterDemoMode,
  mobile,
  type FileEntry,
} from '../core'

// ---------------------------------------------------------------------------
// Public Props
// ---------------------------------------------------------------------------

export interface DevelopmentScreenProps {
  hostId: string
  conversationId: string
  initial?: 'files' | 'diff' | 'terminal' | 'output' | 'preview'
  diffId?: string
  initialPath?: string
  initialFolder?: string
  onBack: () => void
  onQuote: (text: string) => void
}

// ---------------------------------------------------------------------------
// Protocol Decoders (handles both Desktop Kivio & Demo Mode response shapes)
// ---------------------------------------------------------------------------

interface GitCommitItem {
  sha: string
  shortSha: string
  subject: string
  authorName: string
  authorDate: string
  refs: string[]
  filesChanged?: number
  additions?: number
  deletions?: number
}

interface GitBranchItem {
  name: string
  current: boolean
  upstream: string
  ahead: number
  behind: number
  isDefault: boolean
}

function asRecord(val: unknown): Record<string, unknown> | undefined {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : undefined
}

function extractPatch(raw: unknown): { patch: string; truncated: boolean } {
  if (typeof raw === 'string') return { patch: raw, truncated: false }
  const rec = asRecord(raw)
  if (!rec) return { patch: '', truncated: false }
  const patch =
    typeof rec.patch === 'string'
      ? rec.patch
      : typeof rec.diff === 'string'
        ? rec.diff
        : ''
  return { patch, truncated: rec.truncated === true }
}

function parseDirectoryEntries(raw: unknown): FileEntry[] {
  const rec = asRecord(raw)
  const arr = Array.isArray(rec?.entries) ? rec.entries : Array.isArray(raw) ? raw : []
  const out: FileEntry[] = []
  for (const item of arr) {
    const r = asRecord(item)
    if (!r) continue
    const path = typeof r.path === 'string' ? r.path : ''
    if (!path) continue
    const dir = r.kind === 'dir' || r.dir === true || r.isDir === true
    const clean = path.replace(/\/+$/, '')
    const fallbackTitle = clean.slice(clean.lastIndexOf('/') + 1) || path
    const title = typeof r.title === 'string' && r.title ? r.title : typeof r.name === 'string' && r.name ? r.name : fallbackTitle
    out.push({ path, title, dir })
  }
  return out.sort((a, b) => Number(b.dir) - Number(a.dir) || a.title.localeCompare(b.title))
}

function parseFileRead(raw: unknown): {
  content: string
  binary: boolean
  hasMore: boolean
  nextOffset: number
} {
  if (typeof raw === 'string') {
    return { content: raw, binary: false, hasMore: false, nextOffset: raw.length }
  }
  const rec = asRecord(raw)
  if (!rec) return { content: '', binary: false, hasMore: false, nextOffset: 0 }
  const content =
    typeof rec.content === 'string'
      ? rec.content
      : typeof rec.text === 'string'
        ? rec.text
        : ''
  const binary = rec.binary === true
  const size = typeof rec.size === 'number' && Number.isFinite(rec.size) ? rec.size : content.length
  const nextOffset =
    typeof rec.nextOffset === 'number' && Number.isFinite(rec.nextOffset)
      ? rec.nextOffset
      : typeof rec.next === 'number' && Number.isFinite(rec.next)
        ? rec.next
        : content.length
  const hasMore =
    typeof rec.hasMore === 'boolean'
      ? rec.hasMore
      : rec.truncated === true || (size > 0 && nextOffset < size)
  return { content, binary, hasMore, nextOffset }
}

function parseGitCommits(raw: unknown): GitCommitItem[] {
  const rec = asRecord(raw)
  const list = Array.isArray(rec?.commits) ? rec.commits : Array.isArray(raw) ? raw : []
  const out: GitCommitItem[] = []
  for (const item of list) {
    const r = asRecord(item)
    if (!r) continue
    const sha =
      typeof r.sha === 'string' && r.sha
        ? r.sha
        : typeof r.hash === 'string' && r.hash
          ? r.hash
          : ''
    if (!sha) continue
    const shortSha =
      typeof r.shortSha === 'string' && r.shortSha
        ? r.shortSha
        : typeof r.shortHash === 'string' && r.shortHash
          ? r.shortHash
          : sha.slice(0, 7)
    const subject = typeof r.subject === 'string' && r.subject ? r.subject : shortSha
    const authorName =
      typeof r.authorName === 'string'
        ? r.authorName
        : typeof r.author === 'string'
          ? r.author
          : ''
    const authorDate =
      typeof r.authorDate === 'string'
        ? r.authorDate
        : typeof r.date === 'string'
          ? r.date
          : ''
    const refs = Array.isArray(r.refs) ? r.refs.filter((x): x is string => typeof x === 'string') : []
    out.push({
      sha,
      shortSha,
      subject,
      authorName,
      authorDate,
      refs,
      filesChanged: typeof r.filesChanged === 'number' ? r.filesChanged : undefined,
      additions: typeof r.additions === 'number' ? r.additions : undefined,
      deletions: typeof r.deletions === 'number' ? r.deletions : undefined,
    })
  }
  return out
}

function parseGitBranches(raw: unknown): GitBranchItem[] {
  const rec = asRecord(raw)
  const list = Array.isArray(rec?.branches) ? rec.branches : Array.isArray(raw) ? raw : []
  const defaultBranch = typeof rec?.defaultBranch === 'string' ? rec.defaultBranch : ''
  const currentName = typeof rec?.current === 'string' ? rec.current : ''
  const out: GitBranchItem[] = []
  for (const item of list) {
    const r = asRecord(item)
    if (!r) continue
    const name = typeof r.name === 'string' ? r.name : ''
    if (!name) continue
    out.push({
      name,
      current: r.current === true || (Boolean(currentName) && name === currentName),
      upstream: typeof r.upstream === 'string' ? r.upstream : '',
      ahead: typeof r.ahead === 'number' && Number.isFinite(r.ahead) ? r.ahead : 0,
      behind: typeof r.behind === 'number' && Number.isFinite(r.behind) ? r.behind : 0,
      isDefault: r.isDefault === true || (Boolean(defaultBranch) && name === defaultBranch),
    })
  }
  return out
}

function decodeBase64Utf8(b64: string): string {
  try {
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(b64, 'base64').toString('utf8')
    }
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return new TextDecoder().decode(bytes)
  } catch {
    return b64
  }
}

function normalizePreviewUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (/^\d{2,5}$/.test(trimmed)) return `http://127.0.0.1:${trimmed}`
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  return `http://${trimmed}`
}

function formatError(err: unknown, zh: boolean): string {
  if (err instanceof Error && err.message) return err.message
  return zh ? '读取工作区失败' : 'Workspace request failed'
}

// ---------------------------------------------------------------------------
// DevelopmentScreen
// ---------------------------------------------------------------------------

export function DevelopmentScreen(props: DevelopmentScreenProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const isZh = computed(() => kit.locale() === 'zh')

  const mode = computed(() => props.initial ?? 'files')
  const host = computed(() => mobile.hostByKey(props.hostId)())
  const chat = computed(() => mobile.chatById(props.hostId, props.conversationId)())
  const online = computed(() => host()?.status === 'online')
  const permitted = computed(() => Boolean(host()?.full && host()?.writable))

  // Resolved workspace root & capabilities
  const workdir = signal<string>('')
  const capabilities = signal<Record<string, unknown>>({})
  const resolvingWorkspace = signal(false)
  const workspaceError = signal('')
  const reloadToken = signal(0)

  const dock = (
    cmd: `dock_${string}` | 'chat_get_turn_diff',
    args: Record<string, unknown> = {},
  ) =>
    mobile.development(props.hostId, cmd, {
      ...args,
      workdir: workdir() || chat()?.cwd || undefined,
      conversationId: props.conversationId,
    })

  // Resolve cwd + capabilities when entering workspace-backed modes
  let resolveEpoch = 0
  effect(() => {
    const m = mode()
    const hKey = props.hostId
    const cid = props.conversationId
    const dId = props.diffId
    const isOnline = online()
    const _tok = reloadToken()
    void _tok
    if (m === 'output' || (m === 'diff' && Boolean(dId))) return
    if (!isOnline) return
    const epoch = ++resolveEpoch
    const fallbackCwd = untracked(() => chat()?.cwd ?? '')

    queueMicrotask(() => {
      if (epoch !== resolveEpoch) return
      resolvingWorkspace.set(true)
      workspaceError.set('')
      void Promise.all([
        mobile
          .development(hKey, 'dock_resolve_cwd', { conversationId: cid })
          .catch(() => ({ workdir: fallbackCwd })),
        mobile
          .development(hKey, 'dock_capabilities', { conversationId: cid })
          .catch(() => ({})),
      ])
        .then(([cwdRaw, capRaw]) => {
          if (epoch !== resolveEpoch) return
          const cwdRec = asRecord(cwdRaw)
          const resolved =
            (typeof cwdRec?.workdir === 'string' && cwdRec.workdir) ||
            (typeof cwdRec?.cwd === 'string' && cwdRec.cwd) ||
            fallbackCwd
          workdir.set(resolved)
          capabilities.set(asRecord(capRaw) ?? {})
        })
        .catch((err) => {
          if (epoch === resolveEpoch) workspaceError.set(formatError(err, isZh()))
        })
        .finally(() => {
          if (epoch === resolveEpoch) resolvingWorkspace.set(false)
        })
    })
  })

  // ─── Mode 1: Files state ──────────────────────────────────────────────────
  const initialDir = () =>
    props.initialFolder ??
    (props.initialPath && props.initialPath.includes('/')
      ? props.initialPath.slice(0, props.initialPath.lastIndexOf('/'))
      : '')

  const currentFolder = signal(initialDir())
  const fileSearchQuery = signal('')
  const fileEntries = signal<FileEntry[]>([])
  const filesLoading = signal(false)
  const selectedFilePath = signal(props.initialPath ?? '')
  const selectedFileContent = signal('')
  const selectedFileBinary = signal(false)
  const selectedFileHasMore = signal(false)
  const selectedFileNextOffset = signal(0)
  const fileReadLoading = signal(false)

  let searchTimer: ReturnType<typeof setTimeout> | null = null
  cleanup(() => {
    if (searchTimer) clearTimeout(searchTimer)
  })

  const loadDirectoryOrSearch = (folderPath: string, query: string) => {
    if (!online()) return
    filesLoading.set(true)
    const cleanQ = query.trim()
    const req = cleanQ
      ? dock('dock_fs_search', { path: folderPath, query: cleanQ })
      : dock('dock_fs_list', { path: folderPath })
    void req
      .then((raw) => {
        fileEntries.set(parseDirectoryEntries(raw))
      })
      .catch((err) => {
        kit.notice(formatError(err, isZh()), 'danger')
      })
      .finally(() => {
        filesLoading.set(false)
      })
  }

  const readWorkspaceFile = (filePath: string, appendOffset?: number) => {
    if (!online() || !filePath) return
    fileReadLoading.set(true)
    const usePaged = capabilities().filePages === true || appendOffset !== undefined
    const req = usePaged
      ? dock('dock_fs_page', { path: filePath, offset: appendOffset ?? 0 })
      : dock('dock_fs_read', { path: filePath })
    void req
      .then((raw) => {
        const parsed = parseFileRead(raw)
        if (appendOffset && appendOffset > 0) {
          selectedFileContent.update((prev) => prev + parsed.content)
        } else {
          selectedFileContent.set(parsed.content)
        }
        selectedFileBinary.set(parsed.binary)
        selectedFileHasMore.set(parsed.hasMore)
        selectedFileNextOffset.set(parsed.nextOffset)
      })
      .catch((err) => {
        kit.notice(formatError(err, isZh()), 'danger')
      })
      .finally(() => {
        fileReadLoading.set(false)
      })
  }

  effect(() => {
    if (mode() !== 'files') return
    const _wd = workdir()
    const _tok = reloadToken()
    const isOnline = online()
    const resolving = resolvingWorkspace()
    void _wd
    void _tok
    if (!isOnline || resolving) return
    const folder = untracked(() => currentFolder())
    const q = untracked(() => fileSearchQuery())
    queueMicrotask(() => loadDirectoryOrSearch(folder, q))
  })

  effect(() => {
    if (mode() !== 'files') return
    const target = selectedFilePath()
    const _wd = workdir()
    const isOnline = online()
    const resolving = resolvingWorkspace()
    void _wd
    if (!target || !isOnline || resolving) return
    queueMicrotask(() => readWorkspaceFile(target))
  })

  // ─── Mode 2: Diff / Commits / Branches state ──────────────────────────────
  const gitTabIndex = signal(0) // 0 = Changes, 1 = Commits, 2 = Branches
  const diffPatch = signal('')
  const diffTruncated = signal(false)
  const diffLoading = signal(false)
  const diffError = signal('')
  const commits = signal<GitCommitItem[]>([])
  const commitsLoading = signal(false)
  const selectedCommit = signal<GitCommitItem | null>(null)
  const branches = signal<GitBranchItem[]>([])
  const branchesLoading = signal(false)

  let diffEpoch = 0
  effect(() => {
    if (mode() !== 'diff') return
    const _tok = reloadToken()
    const _wd = workdir()
    const isOnline = online()
    const dId = props.diffId
    const resolving = resolvingWorkspace()
    const tab = gitTabIndex()
    const commit = selectedCommit()
    void _tok
    void _wd
    if (!isOnline) return
    const epoch = ++diffEpoch

    // Turn diff via `diffId`
    if (dId) {
      queueMicrotask(() => {
        if (epoch !== diffEpoch) return
        diffLoading.set(true)
        diffError.set('')
        void dock('chat_get_turn_diff', { diffId: dId })
          .then((raw) => {
            if (epoch !== diffEpoch) return
            const parsed = extractPatch(raw)
            diffPatch.set(parsed.patch)
            diffTruncated.set(parsed.truncated)
          })
          .catch((err) => {
            if (epoch === diffEpoch) diffError.set(formatError(err, isZh()))
          })
          .finally(() => {
            if (epoch === diffEpoch) diffLoading.set(false)
          })
      })
      return
    }

    if (resolving) return

    queueMicrotask(() => {
      if (epoch !== diffEpoch) return
      if (tab === 0) {
        diffLoading.set(true)
        diffError.set('')
        void dock('dock_git_diff', { mode: 'working_tree' })
          .then((raw) => {
            if (epoch !== diffEpoch) return
            const parsed = extractPatch(raw)
            diffPatch.set(parsed.patch)
            diffTruncated.set(parsed.truncated)
          })
          .catch((err) => {
            if (epoch === diffEpoch) diffError.set(formatError(err, isZh()))
          })
          .finally(() => {
            if (epoch === diffEpoch) diffLoading.set(false)
          })
      } else if (tab === 1) {
        if (commit) {
          diffLoading.set(true)
          diffError.set('')
          void dock('dock_git_commit_diff', { commit: commit.sha, hash: commit.sha })
            .then((raw) => {
              if (epoch !== diffEpoch) return
              const parsed = extractPatch(raw)
              diffPatch.set(parsed.patch)
              diffTruncated.set(parsed.truncated)
            })
            .catch((err) => {
              if (epoch === diffEpoch) diffError.set(formatError(err, isZh()))
            })
            .finally(() => {
              if (epoch === diffEpoch) diffLoading.set(false)
            })
        } else {
          commitsLoading.set(true)
          void dock('dock_git_log', { limit: 40, skip: 0, allBranches: false })
            .then((raw) => {
              if (epoch === diffEpoch) commits.set(parseGitCommits(raw))
            })
            .catch((err) => kit.notice(formatError(err, isZh()), 'danger'))
            .finally(() => {
              if (epoch === diffEpoch) commitsLoading.set(false)
            })
        }
      } else if (tab === 2) {
        branchesLoading.set(true)
        void dock('dock_git_branches', {})
          .then((raw) => {
            if (epoch === diffEpoch) branches.set(parseGitBranches(raw))
          })
          .catch((err) => kit.notice(formatError(err, isZh()), 'danger'))
          .finally(() => {
            if (epoch === diffEpoch) branchesLoading.set(false)
          })
      }
    })
  })

  // ─── Mode 3: Tool Output ──────────────────────────────────────────────────
  const toolOutputs = computed(() => {
    const msgs = chat()?.messages ?? []
    const rows: {
      id: string
      name: string
      status: string
      output?: string
      error?: string
      arguments?: string
      at: number
    }[] = []
    for (const m of msgs) {
      for (const tool of m.tools ?? []) {
        rows.push({
          id: `${m.id}-${tool.id}`,
          name: tool.name,
          status: tool.status,
          output: tool.output,
          error: tool.error,
          arguments: tool.arguments,
          at: m.createdAt,
        })
      }
    }
    return rows.reverse()
  })

  // ─── Mode 4: Interactive Terminal ─────────────────────────────────────────
  const termSessionId = signal('')
  const termStatus = signal<'connecting' | 'connected' | 'closed'>('closed')
  const termCommandInput = signal('')
  const termOutputText = signal('')
  const termError = signal('')
  let termRef: TerminalRef | null = null
  let termPollTimer: ReturnType<typeof setInterval> | null = null
  let termLastCursor = 0
  let termLastOutputLen = 0
  let termLastSeq = -1
  let termCols = 80
  let termRows = 24
  let termDisposed = false

  const stopTermPolling = () => {
    if (termPollTimer) {
      clearInterval(termPollTimer)
      termPollTimer = null
    }
  }

  cleanup(() => {
    termDisposed = true
    stopTermPolling()
  })

  const appendTerminalChunk = (chunk: string) => {
    if (!chunk) return
    termRef?.write(chunk)
    termOutputText.update((prev) => {
      const next = prev + chunk
      return next.length > 24_000 ? next.slice(-24_000) : next
    })
  }

  const pollTerminalOnce = async (sid: string) => {
    if (!sid || termDisposed) return
    try {
      const raw = asRecord(await dock('dock_terminal_read', { sessionId: sid, cursor: termLastCursor }))
      if (!raw || termDisposed || termSessionId() !== sid) return

      // Desktop Kivio base64 chunk format: `{ data: base64, cursor, truncated, code }`
      if (typeof raw.data === 'string' && typeof raw.cursor === 'number') {
        if (raw.data.length > 0) {
          const decoded = decodeBase64Utf8(raw.data)
          appendTerminalChunk(decoded)
        }
        termLastCursor = raw.cursor
        if (raw.code !== undefined && raw.code !== null) {
          termStatus.set('closed')
          stopTermPolling()
        }
        return
      }

      // Demo Mode full-buffer snapshot format: `{ sessionId, output, closed, seq }`
      if (typeof raw.output === 'string') {
        const seq = typeof raw.seq === 'number' ? raw.seq : termLastSeq + 1
        if (seq !== termLastSeq) {
          const full = raw.output
          if (full.length < termLastOutputLen) {
            // Terminal was cleared
            termRef?.reset()
            termOutputText.set('')
            termLastOutputLen = 0
          }
          const delta = full.slice(termLastOutputLen)
          termLastOutputLen = full.length
          termLastSeq = seq
          if (delta) appendTerminalChunk(delta)
        }
        if (raw.closed === true) {
          termStatus.set('closed')
          stopTermPolling()
        }
      }
    } catch {
      // Transient polling error ignored until next tick
    }
  }

  const startTerminalSession = async () => {
    if (!online() || !permitted()) return
    stopTermPolling()
    termStatus.set('connecting')
    termError.set('')
    termLastCursor = 0
    termLastOutputLen = 0
    termLastSeq = -1
    termOutputText.set('')
    termRef?.reset()
    try {
      const raw = asRecord(await dock('dock_terminal_create', { cols: termCols, rows: termRows }))
      const sid = typeof raw?.sessionId === 'string' ? raw.sessionId : ''
      if (!sid) throw new Error(kit.t('无法创建终端会话', 'Could not start terminal session'))
      termSessionId.set(sid)
      termStatus.set('connected')
      if (typeof raw?.output === 'string' && raw.output) {
        termLastOutputLen = raw.output.length
        termLastSeq = 1
        appendTerminalChunk(raw.output)
      }
      termPollTimer = setInterval(() => {
        void pollTerminalOnce(sid)
      }, 220)
    } catch (err) {
      termStatus.set('closed')
      termError.set(formatError(err, isZh()))
    }
  }

  const writeTerminalData = async (data: string) => {
    const sid = termSessionId()
    if (!sid || !data) return
    try {
      await dock('dock_terminal_write', { sessionId: sid, data })
      void pollTerminalOnce(sid)
    } catch (err) {
      kit.notice(formatError(err, isZh()), 'danger')
    }
  }

  const resizeTerminal = (cols: number, rows: number) => {
    termCols = Math.max(20, cols)
    termRows = Math.max(5, rows)
    const sid = termSessionId()
    if (!sid) return
    void dock('dock_terminal_resize', { sessionId: sid, cols: termCols, rows: termRows }).catch(() => {})
  }

  const closeTerminalSession = async () => {
    const sid = termSessionId()
    if (!sid) return
    const ok = await confirmDestructive({
      title: kit.t('结束终端进程？', 'End terminal session?'),
      description: kit.t(
        '关闭会中断正在运行的进程。若要保留进程，请直接返回。',
        'Closing stops the active process. Go back to leave it running.',
      ),
      confirmLabel: kit.t('结束会话', 'End session'),
      cancelLabel: kit.t('取消', 'Cancel'),
      destructive: true,
    })
    if (!ok) return
    stopTermPolling()
    try {
      await dock('dock_terminal_close', { sessionId: sid })
    } catch {
      // ignore close failures
    }
    termSessionId.set('')
    termStatus.set('closed')
    termRef?.reset()
    kit.notice(kit.t('终端会话已结束', 'Terminal session closed'))
  }

  effect(() => {
    if (mode() !== 'terminal') return
    const _wd = workdir()
    const isOnline = online()
    const isPermitted = permitted()
    const resolving = resolvingWorkspace()
    void _wd
    if (!isOnline || !isPermitted || resolving) return
    const shouldStart = untracked(() => !termSessionId() && termStatus() === 'closed' && !termError())
    if (shouldStart) {
      queueMicrotask(() => {
        if (!termSessionId() && termStatus() === 'closed' && !termError()) {
          void startTerminalSession()
        }
      })
    }
  })

  // ─── Mode 5: Project Preview ──────────────────────────────────────────────
  const previewInput = signal('5173')
  const previewBusy = signal(false)
  const previewUrl = signal('')
  const previewImageUri = signal('')
  const previewError = signal('')

  const loadProjectPreview = async () => {
    if (!online() || !permitted()) return
    const normalized = normalizePreviewUrl(previewInput())
    if (!normalized) return
    previewBusy.set(true)
    previewError.set('')
    try {
      const raw = asRecord(await dock('dock_project_preview', { action: { url: normalized }, url: normalized }))
      previewUrl.set(typeof raw?.url === 'string' && raw.url ? raw.url : normalized)
      if (typeof raw?.imagePngBase64 === 'string' && raw.imagePngBase64) {
        previewImageUri.set(`data:image/png;base64,${raw.imagePngBase64}`)
      } else {
        previewImageUri.set('')
      }
      kit.feedback('confirm')
    } catch (err) {
      previewError.set(formatError(err, isZh()))
    } finally {
      previewBusy.set(false)
    }
  }

  // ─── Nested Back Handling ─────────────────────────────────────────────────
  const handleBack = () => {
    if (mode() === 'files' && selectedFilePath()) {
      selectedFilePath.set('')
      selectedFileContent.set('')
      return
    }
    if (mode() === 'diff' && !props.diffId && gitTabIndex() === 1 && selectedCommit()) {
      selectedCommit.set(null)
      return
    }
    props.onBack()
  }

  const headerTitle = computed(() => {
    switch (mode()) {
      case 'files':
        return kit.t('项目文件', 'Project files')
      case 'diff':
        return props.diffId ? kit.t('本轮改动', 'Turn changes') : kit.t('当前改动', 'Current changes')
      case 'output':
        return kit.t('只读输出', 'Tool output')
      case 'terminal':
        return kit.t('交互终端', 'Terminal')
      case 'preview':
        return kit.t('开发预览', 'Project preview')
    }
  })

  const headerSubtitle = computed(() => {
    const h = host()
    if (!h) return kit.t('未连接主机', 'Disconnected')
    return online() ? h.label : `${h.label} · ${kit.t('离线', 'Offline')}`
  })

  const handleQuoteForward = (quoted: string) => {
    props.onQuote(quoted)
    kit.feedback('confirm')
    kit.notice(kit.t('已引用到对话输入框', 'Quoted into conversation'), 'success')
  }

  return (
    <View
      testID="development-screen"
      style={{
        flex: 1,
        backgroundColor: p().bg,
      }}
    >
      <Header
        testID="dev-header"
        title={headerTitle()}
        subtitle={headerSubtitle()}
        subtitleDot={online() ? p().success : p().muted}
        onBack={handleBack}
        right={
          <If when={mode() !== 'terminal'}>
            <HeaderActionPill>
              <IconButton
                testID="dev-refresh-btn"
                icon="refresh"
                label={kit.t('刷新', 'Refresh')}
                compact
                onPress={() => reloadToken.update((n) => n + 1)}
              />
            </HeaderActionPill>
          </If>
        }
      />

      <TopSyncBar
        active={resolvingWorkspace() || filesLoading() || diffLoading() || commitsLoading() || branchesLoading()}
      />

      {/* ─── Mode: Tool Output (Read-only) ─────────────────────────────────── */}
      <If when={mode() === 'output'}>
        <Scroll
          testID="dev-output-list"
          style={{ flex: 1 }}
          contentStyle={{
            paddingHorizontal: 16,
            paddingTop: 12,
            paddingBottom: 24 + safeArea().bottom,
            gap: 12,
          }}
        >
          <If
            when={toolOutputs().length > 0}
            else={
              <EmptyState
                icon="fileCode"
                title={kit.t('此对话没有可读取的工具输出', 'No tool outputs in this conversation')}
                body={kit.t('当代理执行命令或读写文件后，结果会展示在这里。', 'Tool call logs and errors will appear here.')}
              />
            }
          >
            <Each of={toolOutputs()} key={(item) => item.id}>
              {(item) => (
                <SurfaceCard padded style={{ gap: 10 }}>
                  <View class="flex-row items-center justify-between gap-2">
                    <Txt kind="mono" weight="600" style={{ flex: 1 }}>
                      {item().name}
                    </Txt>
                    <RunStatusBadge status={item().status} />
                  </View>
                  <If when={Boolean(item().arguments)}>
                    <Txt kind="mono" color={p().muted} numberOfLines={2}>
                      {item().arguments}
                    </Txt>
                  </If>
                  <View
                    selectable
                    style={{
                      padding: 10,
                      borderRadius: 10,
                      backgroundColor: item().error ? p().dangerSoft : p().surface,
                    }}
                  >
                    <Txt kind="mono" color={item().error ? p().danger : p().text} selectable>
                      {item().output || item().error || '—'}
                    </Txt>
                  </View>
                  <View class="flex-row justify-end">
                    <KivioButton
                      size="sm"
                      variant="secondary"
                      icon="copy"
                      label={kit.t('复制输出', 'Copy output')}
                      disabled={!item().output && !item().error}
                      onPress={() => {
                        void Clipboard.writeText(item().output || item().error || '')
                        kit.notice(kit.t('已复制输出', 'Output copied'), 'success')
                      }}
                    />
                  </View>
                </SurfaceCard>
              )}
            </Each>
          </If>
        </Scroll>
      </If>

      {/* ─── Mode: Project Files ───────────────────────────────────────────── */}
      <If when={mode() === 'files'}>
        <If
          when={!workspaceError()}
          else={<EmptyState icon="warning" title={workspaceError()} />}
        >
          <FileExplorerView
            testID="dev-files-explorer"
            currentPath={currentFolder()}
            entries={fileEntries()}
            loading={resolvingWorkspace() || filesLoading() || fileReadLoading()}
            searchQuery={fileSearchQuery()}
            selectedFilePath={selectedFilePath() || undefined}
            selectedFileContent={selectedFileContent()}
            selectedFileBinary={selectedFileBinary()}
            selectedFileHasMore={selectedFileHasMore()}
            zh={isZh()}
            onNavigateDir={(dirPath) => {
              selectedFilePath.set('')
              selectedFileContent.set('')
              fileSearchQuery.set('')
              currentFolder.set(dirPath)
              loadDirectoryOrSearch(dirPath, '')
            }}
            onSelectFile={(entry) => {
              selectedFilePath.set(entry.path)
              readWorkspaceFile(entry.path)
            }}
            onSearchChange={(q) => {
              fileSearchQuery.set(q)
              if (searchTimer) clearTimeout(searchTimer)
              searchTimer = setTimeout(() => {
                loadDirectoryOrSearch(currentFolder(), q)
              }, 160)
            }}
            onLoadMoreFile={() => {
              if (selectedFilePath() && selectedFileHasMore()) {
                readWorkspaceFile(selectedFilePath(), selectedFileNextOffset())
              }
            }}
            onQuoteFile={handleQuoteForward}
            onClosePreview={() => {
              selectedFilePath.set('')
              selectedFileContent.set('')
            }}
          />
        </If>
      </If>

      {/* ─── Mode: Diff / Commits / Branches ───────────────────────────────── */}
      <If when={mode() === 'diff'}>
        <View testID="dev-diff-pane" style={{ flex: 1 }}>
          {/* Segmented switcher when viewing workspace diff (not a specific turn diffId) */}
          <If when={!props.diffId}>
            <View
              style={{
                paddingHorizontal: 16,
                paddingVertical: 8,
                borderBottomWidth: 1,
                borderColor: p().border,
                backgroundColor: p().bg,
              }}
            >
              <Segments
                testID="dev-diff-segments"
                noMargin
                variant="pill"
                index={gitTabIndex()}
                onChange={(idx) => {
                  gitTabIndex.set(idx)
                  selectedCommit.set(null)
                }}
                items={[
                  { label: kit.t('当前改动', 'Changes'), testID: 'dev-seg-changes' },
                  { label: kit.t('提交历史', 'Commits'), testID: 'dev-seg-commits' },
                  { label: kit.t('分支', 'Branches'), testID: 'dev-seg-branches' },
                ]}
              />
            </View>
          </If>

          {/* Sub-view A: Working tree diff / Turn diff / Selected commit diff */}
          <If when={Boolean(props.diffId) || gitTabIndex() === 0 || (gitTabIndex() === 1 && Boolean(selectedCommit()))}>
            <If when={Boolean(selectedCommit())}>
              <View
                testID="dev-commit-banner"
                class="flex-row items-center gap-2"
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  backgroundColor: p().surface,
                  borderBottomWidth: 1,
                  borderColor: p().border,
                }}
              >
                <Badge label={selectedCommit()!.shortSha} tone="accent" />
                <Txt kind="meta" color={p().text} numberOfLines={1} style={{ flex: 1 }}>
                  {selectedCommit()!.subject}
                </Txt>
                <KivioButton
                  testID="dev-commit-back-btn"
                  size="sm"
                  variant="plain"
                  label={kit.t('返回列表', 'Back')}
                  onPress={() => selectedCommit.set(null)}
                />
              </View>
            </If>

            <If when={diffTruncated()}>
              <View style={{ paddingHorizontal: 16, paddingVertical: 6, backgroundColor: p().dangerSoft }}>
                <Txt kind="meta" color={p().danger}>
                  {kit.t('电脑截断了部分差异输出', 'Diff output was truncated by the host')}
                </Txt>
              </View>
            </If>

            <If
              when={!diffLoading()}
              else={<SkeletonCode lines={10} />}
            >
              <If
                when={!diffError()}
                else={<EmptyState icon="warning" title={diffError()} />}
              >
                <UnifiedDiffViewer
                  testID="dev-unified-diff"
                  patch={diffPatch()}
                  title={
                    selectedCommit()
                      ? `${selectedCommit()!.shortSha} · ${selectedCommit()!.subject}`
                      : props.diffId
                        ? kit.t('本轮代码改动', 'Turn changes')
                        : undefined
                  }
                  zh={isZh()}
                  onCopy={() => kit.notice(kit.t('已复制代码差异', 'Diff copied'), 'success')}
                  onQuote={handleQuoteForward}
                />
              </If>
            </If>
          </If>

          {/* Sub-view B: Commit History List */}
          <If when={!props.diffId && gitTabIndex() === 1 && !selectedCommit()}>
            <If
              when={!commitsLoading()}
              else={<LoadingView label={kit.t('正在读取提交历史…', 'Loading commits…')} />}
            >
              <Scroll
                testID="dev-commits-list"
                style={{ flex: 1 }}
                contentStyle={{ paddingVertical: 8, paddingBottom: 24 }}
              >
                <If
                  when={commits().length > 0}
                  else={<EmptyState icon="gitCommit" title={kit.t('暂无提交记录', 'No commits found')} />}
                >
                  <Each of={commits()} key={(cm) => cm.sha}>
                    {(cm, idx) => (
                      <Row
                        testID={`dev-commit-${cm().shortSha}`}
                        icon="gitCommit"
                        title={cm().subject}
                        titleLines={2}
                        subtitle={[
                          cm().shortSha,
                          cm().authorName,
                          cm().filesChanged !== undefined
                            ? kit.t(`${cm().filesChanged} 个文件`, `${cm().filesChanged} files`)
                            : '',
                          cm().refs.slice(0, 2).join(', '),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                        right={
                          <View style={{ alignItems: 'flex-end', gap: 2 }}>
                            <Txt kind="meta">{cm().authorDate.slice(0, 10)}</Txt>
                            <If when={cm().additions !== undefined || cm().deletions !== undefined}>
                              <View class="flex-row items-center gap-1.5">
                                <Txt kind="mono" color={p().success} style={{ fontSize: 11.5 }}>
                                  +{cm().additions ?? 0}
                                </Txt>
                                <Txt kind="mono" color={p().danger} style={{ fontSize: 11.5 }}>
                                  -{cm().deletions ?? 0}
                                </Txt>
                              </View>
                            </If>
                          </View>
                        }
                        chevron
                        hideBorder={idx() === commits().length - 1}
                        onPress={() => selectedCommit.set(cm())}
                      />
                    )}
                  </Each>
                </If>
              </Scroll>
            </If>
          </If>

          {/* Sub-view C: Branches List */}
          <If when={!props.diffId && gitTabIndex() === 2}>
            <If
              when={!branchesLoading()}
              else={<LoadingView label={kit.t('正在读取分支…', 'Loading branches…')} />}
            >
              <Scroll
                testID="dev-branches-list"
                style={{ flex: 1 }}
                contentStyle={{ paddingVertical: 8, paddingBottom: 24 }}
              >
                <If
                  when={branches().length > 0}
                  else={<EmptyState icon="gitBranch" title={kit.t('未找到本地分支', 'No local branches')} />}
                >
                  <Each of={branches()} key={(b) => b.name}>
                    {(br, idx) => {
                      const metaParts = () =>
                        [
                          br().upstream,
                          br().ahead > 0 ? `↑${br().ahead}` : '',
                          br().behind > 0 ? `↓${br().behind}` : '',
                          br().isDefault ? kit.t('默认分支', 'Default') : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      return (
                        <Row
                          testID={`dev-branch-${br().name}`}
                          icon="gitBranch"
                          iconColor={br().current ? p().accent : p().muted}
                          title={br().name}
                          subtitle={metaParts() || undefined}
                          selected={br().current}
                          chevron={false}
                          hideBorder={idx() === branches().length - 1}
                          right={
                            <View class="flex-row items-center gap-1.5">
                              <If when={br().isDefault}>
                                <Badge label={kit.t('默认', 'Default')} tone="neutral" />
                              </If>
                              <If when={br().current}>
                                <Badge label={kit.t('当前', 'Current')} tone="accent" dot />
                              </If>
                            </View>
                          }
                        />
                      )
                    }}
                  </Each>
                </If>
              </Scroll>
            </If>
          </If>
        </View>
      </If>

      {/* ─── Mode: Interactive Terminal ────────────────────────────────────── */}
      <If when={mode() === 'terminal'}>
        <View
          testID="dev-terminal-pane"
          style={{
            flex: 1,
            padding: 10,
            paddingBottom: 10 + safeArea().bottom + keyboardFrame().height,
            gap: 8,
          }}
        >
          <If
            when={permitted() || !online()}
            else={
              <EmptyState
                icon="lock"
                title={kit.t('需要完整控制权限', 'Full access required')}
                body={kit.t('请先在电脑端授予完整控制权限后再打开交互终端。', 'Grant full access on your computer to use the interactive terminal.')}
              />
            }
          >
            <If when={Boolean(termError())}>
              <View
                style={{
                  padding: 10,
                  borderRadius: 12,
                  backgroundColor: p().dangerSoft,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <Txt kind="meta" color={p().danger} style={{ flex: 1 }}>
                  {termError()}
                </Txt>
                <KivioButton
                  size="sm"
                  variant="secondary"
                  label={kit.t('重试', 'Retry')}
                  onPress={() => void startTerminalSession()}
                />
              </View>
            </If>

            <If when={!termSessionId() && termStatus() === 'closed'}>
              <View class="flex-row items-center justify-between gap-2" style={{ paddingHorizontal: 4 }}>
                <Txt kind="meta" color={p().muted}>
                  {kit.t('终端会话未启动', 'Terminal session is closed')}
                </Txt>
                <KivioButton
                  testID="dev-terminal-open-btn"
                  size="sm"
                  variant="primary"
                  icon="terminal"
                  label={kit.t('启动终端', 'Start terminal')}
                  disabled={!online()}
                  onPress={() => void startTerminalSession()}
                />
              </View>
            </If>

            <View style={{ flex: 1 }}>
              <NativeTerminalView
                testID="dev-native-terminal"
                title={workdir() ? workdir().split('/').pop() || kit.t('交互终端', 'Terminal') : kit.t('交互终端', 'Terminal')}
                status={termStatus()}
                readOnly={!online() || termStatus() !== 'connected'}
                zh={isZh()}
                onTerminalRef={(ref) => {
                  termRef = ref
                }}
                onData={(data) => void writeTerminalData(data)}
                onResize={(cols, rows) => resizeTerminal(cols, rows)}
                onCloseSession={() => void closeTerminalSession()}
              />
            </View>

            {/* Quick Command Input Bar (works smoothly on touch screens & headless tests) */}
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 14,
                backgroundColor: p().card,
                borderWidth: 1,
                borderColor: p().border,
              }}
            >
              <Txt kind="mono" color={p().accent} weight="700">
                $
              </Txt>
              <Input
                testID="dev-terminal-cmd-input"
                value={termCommandInput()}
                placeholder={kit.t('输入命令并回车（如 ls、git status）…', 'Type a shell command (e.g. ls, git status)…')}
                readonly={termStatus() !== 'connected'}
                onChange={(e) => termCommandInput.set(e.value)}
                onSubmit={() => {
                  const cmd = termCommandInput()
                  if (!cmd.trim() || termStatus() !== 'connected') return
                  termCommandInput.set('')
                  void writeTerminalData(cmd.endsWith('\n') ? cmd : `${cmd}\n`)
                }}
                style={{
                  flex: 1,
                  minHeight: 34,
                  fontSize: 14,
                  fontFamily: 'Menlo, ui-monospace, monospace',
                  color: p().text,
                }}
              />
              <Button
                testID="dev-terminal-cmd-run"
                accessibilityLabel={kit.t('执行命令', 'Run command')}
                disabled={termStatus() !== 'connected' || !termCommandInput().trim()}
                onPress={() => {
                  const cmd = termCommandInput()
                  if (!cmd.trim()) return
                  termCommandInput.set('')
                  void writeTerminalData(cmd.endsWith('\n') ? cmd : `${cmd}\n`)
                }}
                style={{
                  height: 32,
                  paddingHorizontal: 12,
                  borderRadius: 999,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor:
                    termStatus() === 'connected' && termCommandInput().trim()
                      ? p().prominent
                      : p().hover,
                }}
              >
                <Txt
                  kind="meta"
                  weight="600"
                  color={
                    termStatus() === 'connected' && termCommandInput().trim()
                      ? p().onProminent
                      : p().muted
                  }
                >
                  {kit.t('运行', 'Run')}
                </Txt>
              </Button>
            </View>

            {/* Hidden accessibility mirror of latest terminal output for screen readers & inspection */}
            <If when={Boolean(termOutputText())}>
              <Text
                testID="dev-terminal-output-mirror"
                style={{ height: 1, opacity: 0, fontSize: 1 }}
              >
                {termOutputText().replace(/\x1b\[[0-9;]*m/g, '')}
              </Text>
            </If>
          </If>
        </View>
      </If>

      {/* ─── Mode: Project Preview ─────────────────────────────────────────── */}
      <If when={mode() === 'preview'}>
        <Scroll
          testID="dev-preview-pane"
          style={{ flex: 1 }}
          contentStyle={{
            padding: 16,
            paddingBottom: 24 + safeArea().bottom,
            gap: 14,
          }}
        >
          <SurfaceCard padded style={{ gap: 12 }}>
            <Txt kind="meta" color={p().secondary}>
              {kit.t(
                '输入项目本地服务端口或地址，由电脑端读取预览信息与截图。',
                'Enter a local port or loopback URL to inspect the project preview from your host.',
              )}
            </Txt>
            <Field
              testID="dev-preview-url-input"
              label={kit.t('端口或本地地址', 'Port or loopback URL')}
              value={previewInput()}
              onChange={(v) => previewInput.set(v)}
              placeholder="5173"
              onSubmit={() => void loadProjectPreview()}
            />
            <KivioButton
              testID="dev-preview-load-btn"
              icon="globe"
              label={kit.t('获取项目预览', 'Load preview')}
              busy={previewBusy()}
              disabled={!online() || !permitted() || !previewInput().trim()}
              onPress={() => void loadProjectPreview()}
            />
          </SurfaceCard>

          <If when={Boolean(previewError())}>
            <View style={{ padding: 12, borderRadius: 12, backgroundColor: p().dangerSoft }}>
              <Txt kind="meta" color={p().danger}>
                {previewError()}
              </Txt>
            </View>
          </If>

          <If when={Boolean(previewUrl())}>
            <SurfaceCard padded style={{ gap: 10 }}>
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-2" style={{ flex: 1 }}>
                  <Glyph name="globe" size={16} color={p().accent} />
                  <Txt kind="mono" numberOfLines={1} style={{ flex: 1 }}>
                    {previewUrl()}
                  </Txt>
                </View>
              </View>
              <View class="flex-row items-center gap-2">
                <KivioButton
                  testID="dev-preview-copy-url"
                  size="sm"
                  variant="secondary"
                  icon="copy"
                  label={kit.t('复制地址', 'Copy URL')}
                  onPress={() => {
                    void Clipboard.writeText(previewUrl())
                    kit.notice(kit.t('已复制预览地址', 'Preview URL copied'), 'success')
                  }}
                />
                <KivioButton
                  testID="dev-preview-open-url"
                  size="sm"
                  variant="primary"
                  icon="externalLink"
                  label={kit.t('在浏览器打开', 'Open URL')}
                  onPress={() => void openUrl(previewUrl())}
                />
              </View>
              <If when={Boolean(previewImageUri())}>
                <Image
                  src={previewImageUri()}
                  style={{
                    width: '100%',
                    height: 360,
                    borderRadius: 12,
                    objectFit: 'contain',
                    backgroundColor: p().surface,
                  }}
                />
              </If>
            </SurfaceCard>
          </If>
        </Scroll>
      </If>
    </View>
  )
}

// ---------------------------------------------------------------------------
// Headless Test Harness Bootstrapper (active ONLY when `__kivio_screen_test__` is set in Storage)
// ---------------------------------------------------------------------------

void Storage.getItem('__kivio_screen_test__')
  .then((raw) => {
    if (!raw || !raw.startsWith('development')) return
    const parts = raw.split(':')
    const initialMode = (parts[1] || 'diff') as DevelopmentScreenProps['initial']
    const hostId = parts[2] || DEMO_HOST_MAC
    const convId = parts[3] || DEMO_CONV_MAIN
    const diffId = parts[4] || undefined
    enterDemoMode()

    function DevelopmentTestHarness() {
      const lastEvent = signal('ready')
      return (
        <KivioProvider initialLocale="zh" disableStorage>
          <View style={{ flex: 1 }}>
            <Text testID="dev-harness-event" style={{ fontSize: 10, height: 14 }}>
              {`EVENT:${lastEvent()}`}
            </Text>
            <DevelopmentScreen
              hostId={hostId}
              conversationId={convId}
              initial={initialMode}
              diffId={diffId}
              onBack={() => lastEvent.set('back')}
              onQuote={(text) => lastEvent.set(`quote:${text.slice(0, 40)}`)}
            />
          </View>
        </KivioProvider>
      )
    }

    mount(DevelopmentTestHarness)
  })
  .catch(() => {})
