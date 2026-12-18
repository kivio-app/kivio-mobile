// Developer Inspector components built on NSH 0.10.0 native primitives:
// - UnifiedDiffViewer (NSH native <DiffView> + file selector, +/- stats, hunk nav, copy/quote)
// - FileExplorerView (breadcrumbs, search, directory list, native <TextView> file preview + quote)
// - NativeTerminalView (NSH native <Terminal> + touch quick-key bar + session controls)
import { Clipboard, Scroll, Text, View, computed, linkedSignal, signal } from 'nsh'
import {
  Button,
  DiffView,
  Input,
  Terminal,
  TextView,
  type DiffLineRange,
  type DiffViewRef,
  type TerminalRef,
} from 'nsh/base'
import type { FileEntry } from '../../src/core/types'
import {
  currentPalette,
  formatCodeQuote,
  parsePatch,
  safeHaptic,
  tr,
  type PatchFile,
} from './utils'

// ---------------------------------------------------------------------------
// UnifiedDiffViewer
// ---------------------------------------------------------------------------

export interface UnifiedDiffViewerProps {
  patch: string
  title?: string
  zh?: boolean
  testID?: string
  onQuote?: (quotedMarkdown: string) => void
  onCopy?: (text: string) => void
}

function basename(path: string): string {
  const clean = path.replace(/\/+$/, '')
  const idx = clean.lastIndexOf('/')
  return idx >= 0 ? clean.slice(idx + 1) : clean
}

export function UnifiedDiffViewer(props: UnifiedDiffViewerProps) {
  const c = () => currentPalette()
  const files = computed<PatchFile[]>(() => parsePatch(props.patch || ''))
  const selectedFileIndex = linkedSignal(() => {
    const _len = files().length
    return 0
  })
  const softWrap = signal(true)
  const hunkIndex = linkedSignal(() => {
    const _idx = selectedFileIndex()
    return 0
  })
  const selectedRange = linkedSignal<DiffLineRange | null>(() => {
    const _idx = selectedFileIndex()
    return null
  })
  const copied = signal(false)
  let diffRef: DiffViewRef | null = null

  const activeFile = computed<PatchFile | undefined>(() => files()[selectedFileIndex()])
  const totalAdds = computed(() => files().reduce((sum, f) => sum + f.adds, 0))
  const totalDeletes = computed(() => files().reduce((sum, f) => sum + f.deletes, 0))
  const activeHunkCount = computed(() => {
    const f = activeFile()
    if (!f) return 0
    return f.lines.filter((l) => l.mark === '@').length
  })

  const activePatchText = computed(() => {
    const f = activeFile()
    if (f?.rawPatch) return f.rawPatch
    return props.patch || ''
  })

  const goHunk = (delta: number) => {
    const count = activeHunkCount()
    if (count <= 0) return
    const next = (hunkIndex() + delta + count) % count
    hunkIndex.set(next)
    safeHaptic('selection')
    diffRef?.goToHunk(next)
  }

  const readSelectedOrPatch = async (): Promise<string> => {
    if (diffRef) {
      try {
        const sel = await diffRef.selectedText()
        if (sel.trim()) return sel
      } catch {
        // fallback to active file patch
      }
    }
    return activePatchText()
  }

  const handleCopy = async () => {
    const content = await readSelectedOrPatch()
    if (!content) return
    void Clipboard.writeText(content)
      .then(() => {
        copied.set(true)
        safeHaptic('success')
        props.onCopy?.(content)
        setTimeout(() => copied.set(false), 1500)
      })
      .catch(() => {
        props.onCopy?.(content)
      })
  }

  const handleQuote = async () => {
    const content = await readSelectedOrPatch()
    if (!content) return
    const path = activeFile()?.path || props.title || 'diff'
    const quote = formatCodeQuote(path, content, undefined, 'diff')
    safeHaptic('selection')
    props.onQuote?.(quote)
  }

  return (
    <View
      testID={props.testID ?? 'unified-diff-viewer'}
      style={{
        flex: 1,
        backgroundColor: c().bg,
        gap: 8,
      }}
    >
      {/* Top summary + toolbar */}
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: 8,
          backgroundColor: c().card,
          borderBottomWidth: 1,
          borderColor: c().border,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={{ fontSize: 13.5, fontWeight: '600', color: c().text }}>
            {props.title ||
              tr(props.zh, `${files().length} 个变更文件`, `${files().length} changed files`)}
          </Text>
          <Text style={{ fontSize: 12.5, fontWeight: '700', color: c().success }}>+{totalAdds()}</Text>
          <Text style={{ fontSize: 12.5, fontWeight: '700', color: c().danger }}>-{totalDeletes()}</Text>
        </View>

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <If when={activeHunkCount() > 0}>
            <Button
              testID={props.testID ? `${props.testID}-prev-hunk` : 'diff-prev-hunk'}
              accessibilityLabel={tr(props.zh, '上一处改动', 'Previous hunk')}
              onPress={() => goHunk(-1)}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 8,
                backgroundColor: c().surface,
                borderWidth: 1,
                borderColor: c().border,
              }}
            >
              <Text style={{ fontSize: 12, color: c().text }}>↑</Text>
            </Button>
            <Text style={{ fontSize: 12, color: c().muted }}>
              {hunkIndex() + 1}/{activeHunkCount()}
            </Text>
            <Button
              testID={props.testID ? `${props.testID}-next-hunk` : 'diff-next-hunk'}
              accessibilityLabel={tr(props.zh, '下一处改动', 'Next hunk')}
              onPress={() => goHunk(1)}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 8,
                backgroundColor: c().surface,
                borderWidth: 1,
                borderColor: c().border,
              }}
            >
              <Text style={{ fontSize: 12, color: c().text }}>↓</Text>
            </Button>
          </If>

          <Button
            testID={props.testID ? `${props.testID}-wrap` : 'diff-wrap-toggle'}
            accessibilityLabel={tr(props.zh, '自动换行', 'Toggle wrap')}
            selected={softWrap()}
            onPress={() => softWrap.update((v) => !v)}
            style={{
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: 8,
              backgroundColor: softWrap() ? c().soft : c().surface,
              borderWidth: 1,
              borderColor: softWrap() ? c().softLine : c().border,
            }}
          >
            <Text style={{ fontSize: 12, fontWeight: '600', color: softWrap() ? c().accent : c().muted }}>
              {tr(props.zh, '换行', 'Wrap')}
            </Text>
          </Button>

          <Button
            testID={props.testID ? `${props.testID}-copy` : 'diff-copy-btn'}
            accessibilityLabel={tr(props.zh, '复制改动', 'Copy diff')}
            onPress={() => void handleCopy()}
            style={{
              paddingHorizontal: 9,
              paddingVertical: 4,
              borderRadius: 8,
              backgroundColor: c().surface,
              borderWidth: 1,
              borderColor: c().border,
            }}
          >
            <Text style={{ fontSize: 12, fontWeight: '600', color: copied() ? c().success : c().text }}>
              {copied() ? tr(props.zh, '✓ 已复制', '✓ Copied') : tr(props.zh, '复制', 'Copy')}
            </Text>
          </Button>

          <If when={Boolean(props.onQuote)}>
            <Button
              testID={props.testID ? `${props.testID}-quote` : 'diff-quote-btn'}
              accessibilityLabel={tr(props.zh, '引用到对话', 'Quote to chat')}
              onPress={() => void handleQuote()}
              style={{
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 8,
                backgroundColor: c().soft,
                borderWidth: 1,
                borderColor: c().softLine,
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: '600', color: c().accent }}>
                {selectedRange()
                  ? tr(props.zh, '引用选中行', 'Quote lines')
                  : tr(props.zh, '引用', 'Quote')}
              </Text>
            </Button>
          </If>
        </View>
      </View>

      {/* File selector strip */}
      <If when={files().length > 0}>
        <Scroll
          horizontal
          scrollbar={false}
          contentStyle={{ flexDirection: 'row', paddingHorizontal: 12, gap: 6 }}
        >
          <Each of={files()} key={(f, i) => `${f.path}-${i}`}>
            {(file, idx) => {
              const active = () => selectedFileIndex() === idx()
              return (
                <Button
                  testID={props.testID ? `${props.testID}-file-${idx()}` : `diff-file-${idx()}`}
                  selected={active()}
                  onPress={() => {
                    safeHaptic('selection')
                    selectedFileIndex.set(idx())
                    hunkIndex.set(0)
                    selectedRange.set(null)
                  }}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: 10,
                    backgroundColor: active() ? c().soft : c().card,
                    borderWidth: 1,
                    borderColor: active() ? c().softLine : c().border,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 12.5,
                      fontWeight: active() ? '600' : '500',
                      color: active() ? c().accent : c().text,
                    }}
                  >
                    {basename(file().path)}
                  </Text>
                  <If when={file().binary}>
                    <Text style={{ fontSize: 11, color: c().muted }}>bin</Text>
                  </If>
                  <If when={!file().binary && file().adds > 0}>
                    <Text style={{ fontSize: 11.5, fontWeight: '600', color: c().success }}>
                      +{file().adds}
                    </Text>
                  </If>
                  <If when={!file().binary && file().deletes > 0}>
                    <Text style={{ fontSize: 11.5, fontWeight: '600', color: c().danger }}>
                      -{file().deletes}
                    </Text>
                  </If>
                </Button>
              )
            }}
          </Each>
        </Scroll>
      </If>

      {/* Native DiffView */}
      <If
        when={Boolean(activePatchText().trim())}
        else={
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
            <Text style={{ fontSize: 14, color: c().muted }}>
              {tr(props.zh, '当前没有代码改动', 'No diff changes to display')}
            </Text>
          </View>
        }
      >
        <If
          when={Boolean(activeFile()?.binary)}
          else={
            <DiffView
              ref={(r) => {
                diffRef = r
              }}
              testID={props.testID ? `${props.testID}-native-diff` : 'native-diff-view'}
              patch={activePatchText()}
              layout="unified"
              inline="wordAlt"
              indicators="bars"
              lineNumbers
              softWrap={softWrap()}
              selectLineOnPress
              onLineSelectionChange={(e) => selectedRange.set(e.range)}
              style={{ flex: 1 }}
            />
          }
        >
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
            <Text style={{ fontSize: 14, color: c().muted }}>
              {tr(props.zh, '二进制文件，无法显示文本差异', 'Binary file — text diff unavailable')}
            </Text>
          </View>
        </If>
      </If>
    </View>
  )
}

// ---------------------------------------------------------------------------
// FileExplorerView
// ---------------------------------------------------------------------------

export interface FileExplorerViewProps {
  currentPath: string
  entries: readonly FileEntry[]
  loading?: boolean
  searchQuery?: string
  selectedFilePath?: string
  selectedFileContent?: string
  selectedFileBinary?: boolean
  selectedFileHasMore?: boolean
  zh?: boolean
  testID?: string
  onNavigateDir: (path: string) => void
  onSelectFile: (entry: FileEntry) => void
  onSearchChange?: (query: string) => void
  onLoadMoreFile?: () => void
  onQuoteFile?: (quotedMarkdown: string) => void
  onClosePreview?: () => void
}

function guessFenceLanguage(path: string): string {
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
    kt: 'kotlin',
    json: 'json',
    md: 'markdown',
    markdown: 'markdown',
    yaml: 'yaml',
    yml: 'yaml',
    toml: 'toml',
    sh: 'bash',
    zsh: 'bash',
    css: 'css',
    html: 'html',
    sql: 'sql',
  }
  return map[ext] ?? ''
}

export function FileExplorerView(props: FileExplorerViewProps) {
  const c = () => currentPalette()
  const localSearch = signal(props.searchQuery ?? '')
  const renderMarkdown = signal(true)
  const copied = signal(false)

  const effectiveSearch = computed(() =>
    props.searchQuery !== undefined ? props.searchQuery : localSearch(),
  )

  const breadcrumbs = computed(() => {
    const clean = (props.currentPath || '').replace(/^\/+|\/+$/g, '')
    if (!clean) return [] as { label: string; path: string }[]
    const parts = clean.split('/')
    return parts.map((part, idx) => ({
      label: part,
      path: parts.slice(0, idx + 1).join('/'),
    }))
  })

  const filteredEntries = computed(() => {
    const q = effectiveSearch().trim().toLowerCase()
    const list = props.entries
    if (!q || props.onSearchChange) return list
    return list.filter(
      (e) => e.title.toLowerCase().includes(q) || e.path.toLowerCase().includes(q),
    )
  })

  const isMarkdownFile = computed(() =>
    Boolean(props.selectedFilePath && /\.(?:md|markdown|mdx)$/i.test(props.selectedFilePath)),
  )

  const previewMarkdown = computed(() => {
    const content = props.selectedFileContent ?? ''
    if (!content) return ''
    if (isMarkdownFile() && renderMarkdown()) return content
    const lang = guessFenceLanguage(props.selectedFilePath ?? '')
    const fence = '`'.repeat(1 + (content.match(/`+/g) || []).reduce((m, s) => Math.max(m, s.length), 2))
    return `${fence}${lang}\n${content}\n${fence}`
  })

  return (
    <View
      testID={props.testID ?? 'file-explorer-view'}
      style={{ flex: 1, backgroundColor: c().bg, gap: 8 }}
    >
      {/* Breadcrumb + Search bar */}
      <View
        style={{
          paddingHorizontal: 12,
          paddingTop: 8,
          paddingBottom: 8,
          backgroundColor: c().card,
          borderBottomWidth: 1,
          borderColor: c().border,
          gap: 8,
        }}
      >
        <Scroll horizontal scrollbar={false} contentStyle={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <Button
            onPress={() => props.onNavigateDir('')}
            style={{
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: 8,
              backgroundColor: c().surface,
            }}
          >
            <Text style={{ fontSize: 12.5, fontWeight: '600', color: c().accent }}>~</Text>
          </Button>
          <Each of={breadcrumbs()} key={(b) => b.path}>
            {(crumb) => (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Text style={{ fontSize: 12, color: c().muted }}>/</Text>
                <Button
                  onPress={() => props.onNavigateDir(crumb().path)}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: 8,
                    backgroundColor: c().surface,
                  }}
                >
                  <Text style={{ fontSize: 12.5, fontWeight: '500', color: c().text }}>{crumb().label}</Text>
                </Button>
              </View>
            )}
          </Each>
        </Scroll>

        <Input
          testID={props.testID ? `${props.testID}-search` : 'file-explorer-search'}
          value={effectiveSearch()}
          placeholder={tr(props.zh, '搜索文件或目录…', 'Search files or folders…')}
          onChange={(e) => {
            if (props.searchQuery === undefined) localSearch.set(e.value)
            props.onSearchChange?.(e.value)
          }}
          style={{
            minHeight: 38,
            paddingHorizontal: 12,
            paddingVertical: 6,
            borderRadius: 12,
            backgroundColor: c().surface,
            borderWidth: 1,
            borderColor: c().border,
            fontSize: 14,
            color: c().text,
          }}
        />
      </View>

      {/* File Preview Pane (when a file is selected) */}
      <If
        when={Boolean(props.selectedFilePath)}
        else={
          <Scroll style={{ flex: 1 }} contentStyle={{ paddingHorizontal: 12, paddingBottom: 20, gap: 4 }}>
            <If when={Boolean(props.loading)}>
              <Text style={{ fontSize: 13, color: c().muted, padding: 12 }}>
                {tr(props.zh, '正在加载目录…', 'Loading directory…')}
              </Text>
            </If>
            <If when={!props.loading && filteredEntries().length === 0}>
              <Text style={{ fontSize: 13.5, color: c().muted, padding: 16 }}>
                {tr(props.zh, '没有匹配的文件', 'No matching files')}
              </Text>
            </If>
            <Each of={filteredEntries()} key={(entry) => entry.path}>
              {(entry) => (
                <Button
                  testID={props.testID ? `${props.testID}-entry-${entry().path}` : undefined}
                  onPress={() => {
                    safeHaptic('selection')
                    if (entry().dir) props.onNavigateDir(entry().path)
                    else props.onSelectFile(entry())
                  }}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                    minHeight: 42,
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: 12,
                    backgroundColor: c().card,
                    borderWidth: 1,
                    borderColor: c().border,
                  }}
                >
                  <Text style={{ fontSize: 14 }}>{entry().dir ? '📁' : '📄'}</Text>
                  <Text style={{ flex: 1, fontSize: 14, fontWeight: '500', color: c().text, numberOfLines: 1 }}>
                    {entry().title}
                  </Text>
                  <If when={entry().dir}>
                    <Text style={{ fontSize: 13, color: c().muted }}>›</Text>
                  </If>
                </Button>
              )}
            </Each>
          </Scroll>
        }
      >
        <View style={{ flex: 1, gap: 8 }}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              paddingHorizontal: 12,
            }}
          >
            <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <If when={Boolean(props.onClosePreview)}>
                <Button
                  onPress={() => props.onClosePreview?.()}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: 8,
                    backgroundColor: c().surface,
                  }}
                >
                  <Text style={{ fontSize: 12.5, color: c().accent }}>‹ {tr(props.zh, '返回', 'Back')}</Text>
                </Button>
              </If>
              <Text style={{ flex: 1, fontSize: 13, fontWeight: '600', color: c().text, numberOfLines: 1 }}>
                {props.selectedFilePath}
              </Text>
            </View>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              <If when={isMarkdownFile()}>
                <Button
                  onPress={() => renderMarkdown.update((v) => !v)}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: 8,
                    backgroundColor: c().surface,
                    borderWidth: 1,
                    borderColor: c().border,
                  }}
                >
                  <Text style={{ fontSize: 12, color: c().secondary }}>
                    {renderMarkdown() ? tr(props.zh, '源码', 'Raw') : tr(props.zh, '渲染', 'Preview')}
                  </Text>
                </Button>
              </If>
              <Button
                onPress={() => {
                  const content = props.selectedFileContent ?? ''
                  if (!content) return
                  void Clipboard.writeText(content).then(() => {
                    copied.set(true)
                    safeHaptic('success')
                    setTimeout(() => copied.set(false), 1400)
                  })
                }}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 8,
                  backgroundColor: c().surface,
                  borderWidth: 1,
                  borderColor: c().border,
                }}
              >
                <Text style={{ fontSize: 12, color: copied() ? c().success : c().text }}>
                  {copied() ? tr(props.zh, '✓ 已复制', '✓ Copied') : tr(props.zh, '复制', 'Copy')}
                </Text>
              </Button>
              <If when={Boolean(props.onQuoteFile && props.selectedFileContent)}>
                <Button
                  onPress={() => {
                    const lang = guessFenceLanguage(props.selectedFilePath ?? '')
                    props.onQuoteFile?.(
                      formatCodeQuote(props.selectedFilePath!, props.selectedFileContent!, 1, lang),
                    )
                  }}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: 8,
                    backgroundColor: c().soft,
                    borderWidth: 1,
                    borderColor: c().softLine,
                  }}
                >
                  <Text style={{ fontSize: 12, fontWeight: '600', color: c().accent }}>
                    {tr(props.zh, '引用', 'Quote')}
                  </Text>
                </Button>
              </If>
            </View>
          </View>

          <Scroll style={{ flex: 1 }} contentStyle={{ paddingHorizontal: 12, paddingBottom: 24, gap: 10 }}>
            <If
              when={Boolean(props.selectedFileBinary)}
              else={
                <TextView
                  markdown={previewMarkdown()}
                  options={{ math: true, alerts: true, links: true }}
                  selectable
                  codeBlockActions={[{ id: 'copy' }]}
                />
              }
            >
              <Text style={{ fontSize: 13.5, color: c().muted }}>
                {tr(props.zh, '二进制文件，无法预览内容', 'Binary file — preview unavailable')}
              </Text>
            </If>

            <If when={Boolean(props.selectedFileHasMore && props.onLoadMoreFile)}>
              <Button
                onPress={() => props.onLoadMoreFile?.()}
                style={{
                  minHeight: 40,
                  borderRadius: 999,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: c().surface,
                  borderWidth: 1,
                  borderColor: c().border,
                }}
              >
                <Text style={{ fontSize: 13.5, fontWeight: '600', color: c().text }}>
                  {tr(props.zh, '加载更多内容', 'Load more')}
                </Text>
              </Button>
            </If>
          </Scroll>
        </View>
      </If>
    </View>
  )
}

// ---------------------------------------------------------------------------
// NativeTerminalView
// ---------------------------------------------------------------------------

export interface NativeTerminalViewProps {
  title?: string
  status?: 'connecting' | 'connected' | 'closed'
  readOnly?: boolean
  scrollback?: number
  initialOutput?: string
  zh?: boolean
  testID?: string
  onData?: (data: string) => void
  onResize?: (cols: number, rows: number) => void
  onCloseSession?: () => void
  onTerminalRef?: (ref: TerminalRef) => void
}

const TERMINAL_QUICK_KEYS: readonly { id: string; label: string; sequence: string }[] = [
  { id: 'esc', label: 'Esc', sequence: '\x1b' },
  { id: 'tab', label: 'Tab', sequence: '\t' },
  { id: 'up', label: '↑', sequence: '\x1b[A' },
  { id: 'down', label: '↓', sequence: '\x1b[B' },
  { id: 'left', label: '←', sequence: '\x1b[D' },
  { id: 'right', label: '→', sequence: '\x1b[C' },
  { id: 'ctrl-c', label: 'Ctrl+C', sequence: '\x03' },
  { id: 'ctrl-d', label: 'Ctrl+D', sequence: '\x04' },
  { id: 'ctrl-l', label: 'Ctrl+L', sequence: '\x0c' },
]

export function NativeTerminalView(props: NativeTerminalViewProps) {
  const c = () => currentPalette()
  const copied = signal(false)
  let termRef: TerminalRef | null = null
  let wroteInitial = false

  const sendSeq = (seq: string) => {
    if (props.readOnly) return
    safeHaptic('selection')
    props.onData?.(seq)
    termRef?.focus()
  }

  const handlePaste = async () => {
    if (props.readOnly) return
    try {
      const text = await Clipboard.readText()
      if (text) {
        safeHaptic('selection')
        props.onData?.(text)
      }
    } catch {
      // clipboard unavailable
    }
  }

  const handleCopy = async () => {
    if (!termRef) return
    try {
      const content = await termRef.text()
      if (content) {
        await Clipboard.writeText(content)
        copied.set(true)
        safeHaptic('success')
        setTimeout(() => copied.set(false), 1400)
      }
    } catch {
      // ignore
    }
  }

  const statusColor = () => {
    if (props.status === 'connected') return c().success
    if (props.status === 'connecting') return c().warning
    return c().muted
  }

  return (
    <View
      testID={props.testID ?? 'native-terminal-view'}
      style={{
        flex: 1,
        backgroundColor: '#151618',
        borderRadius: 14,
        overflow: 'hidden',
        borderWidth: 1,
        borderColor: c().border,
      }}
    >
      {/* Session Control Header */}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: 8,
          backgroundColor: '#1c1d21',
          borderBottomWidth: 1,
          borderColor: '#2c2e34',
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, flex: 1 }}>
          <View
            style={{
              width: 8,
              height: 8,
              borderRadius: 4,
              backgroundColor: statusColor(),
            }}
          />
          <Text style={{ fontSize: 13, fontWeight: '600', color: '#f2f2f5', numberOfLines: 1 }}>
            {props.title || tr(props.zh, '交互终端', 'Terminal')}
          </Text>
        </View>

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Button
            testID={props.testID ? `${props.testID}-reset` : 'terminal-reset-btn'}
            accessibilityLabel={tr(props.zh, '清屏', 'Clear terminal')}
            onPress={() => {
              safeHaptic('selection')
              termRef?.reset()
            }}
            style={{
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: 7,
              backgroundColor: '#282a30',
            }}
          >
            <Text style={{ fontSize: 11.5, color: '#cbcdd6' }}>{tr(props.zh, '清屏', 'Clear')}</Text>
          </Button>
          <If when={Boolean(props.onCloseSession)}>
            <Button
              testID={props.testID ? `${props.testID}-end` : 'terminal-end-btn'}
              accessibilityLabel={tr(props.zh, '结束终端会话', 'End terminal session')}
              onPress={() => {
                safeHaptic('warning')
                props.onCloseSession?.()
              }}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 7,
                backgroundColor: 'rgba(255, 135, 122, 0.16)',
              }}
            >
              <Text style={{ fontSize: 11.5, fontWeight: '600', color: '#ff877a' }}>
                {tr(props.zh, '结束', 'End')}
              </Text>
            </Button>
          </If>
        </View>
      </View>

      {/* Native VT100/ANSI Terminal */}
      <Terminal
        ref={(r) => {
          termRef = r
          props.onTerminalRef?.(r)
          if (!wroteInitial && props.initialOutput) {
            wroteInitial = true
            r.write(props.initialOutput)
          }
        }}
        testID={props.testID ? `${props.testID}-emulator` : 'native-terminal-emulator'}
        scrollback={props.scrollback ?? 1500}
        readOnly={Boolean(props.readOnly)}
        cursorBlink
        accessibilityLabel={props.title || tr(props.zh, '交互终端', 'Terminal')}
        onData={(e) => props.onData?.(e.data)}
        onResize={(e) => props.onResize?.(e.cols, e.rows)}
        style={{ flex: 1, padding: 8, backgroundColor: '#151618' }}
      />

      {/* Touch-friendly Quick-Key Bar */}
      <View
        style={{
          borderTopWidth: 1,
          borderColor: '#2c2e34',
          backgroundColor: '#1c1d21',
          paddingVertical: 6,
        }}
      >
        <Scroll
          horizontal
          scrollbar={false}
          contentStyle={{ flexDirection: 'row', paddingHorizontal: 10, gap: 6 }}
        >
          <Each of={TERMINAL_QUICK_KEYS} key={(k) => k.id}>
            {(keyDef) => (
              <Button
                testID={props.testID ? `${props.testID}-key-${keyDef().id}` : `terminal-key-${keyDef().id}`}
                accessibilityLabel={keyDef().label}
                disabled={Boolean(props.readOnly)}
                onPress={() => sendSeq(keyDef().sequence)}
                style={{
                  minWidth: 38,
                  height: 32,
                  paddingHorizontal: 10,
                  borderRadius: 8,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: '#282a30',
                  borderWidth: 1,
                  borderColor: '#363942',
                }}
              >
                <Text style={{ fontSize: 12.5, fontWeight: '600', color: '#f2f2f5' }}>
                  {keyDef().label}
                </Text>
              </Button>
            )}
          </Each>

          <Button
            testID={props.testID ? `${props.testID}-paste` : 'terminal-key-paste'}
            accessibilityLabel={tr(props.zh, '粘贴', 'Paste')}
            disabled={Boolean(props.readOnly)}
            onPress={() => void handlePaste()}
            style={{
              height: 32,
              paddingHorizontal: 10,
              borderRadius: 8,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: '#282a30',
              borderWidth: 1,
              borderColor: '#363942',
            }}
          >
            <Text style={{ fontSize: 12.5, fontWeight: '600', color: '#85adff' }}>
              {tr(props.zh, '粘贴', 'Paste')}
            </Text>
          </Button>

          <Button
            testID={props.testID ? `${props.testID}-copy` : 'terminal-key-copy'}
            accessibilityLabel={tr(props.zh, '复制终端内容', 'Copy terminal output')}
            onPress={() => void handleCopy()}
            style={{
              height: 32,
              paddingHorizontal: 10,
              borderRadius: 8,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: '#282a30',
              borderWidth: 1,
              borderColor: '#363942',
            }}
          >
            <Text style={{ fontSize: 12.5, fontWeight: '600', color: copied() ? '#6fdca3' : '#cbcdd6' }}>
              {copied() ? tr(props.zh, '✓ 已复制', '✓ Copied') : tr(props.zh, '复制', 'Copy')}
            </Text>
          </Button>
        </Scroll>
      </View>
    </View>
  )
}
