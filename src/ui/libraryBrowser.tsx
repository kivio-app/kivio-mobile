import { corners } from './corners'
import { MotionPress as Pressable } from './phoneMotion'
import React, { useEffect, useState, useRef, useSyncExternalStore } from 'react'
import { ActivityIndicator, Image, Keyboard, ScrollView, Text, TextInput, View } from 'react-native'
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  BookOpen,
  Bot,
  Brain,
  Check,
  ChevronRight,
  ChevronDown,
  CloudDownload,
  FileText,
  FolderOpen,
  HardDrive,
  Image as Photo,
  Layers,
  Monitor,
  NotebookPen,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Smartphone,
  Trash2,
  TriangleAlert,
  X,
  type LucideIcon,
} from 'lucide-react-native'
import { library, mobile, type Host } from '../core'
import { LocalCode } from '../development/sourceLines'
import { compareText } from '../core/libraryDiff'
import { libraryDevice, libraryKinds, type LibraryKind, type Reading } from '../core/libraryRemote'
import {
  appendMemory,
  maxEditableBytes,
  sectionSize,
  textSection,
  newcomers,
  planStats,
  recordOf,
  sizeOf,
  type Collection,
  type SyncStats,
  type Settings,
  type Snapshot,
  type RecordFile,
  type Resolution,
} from '../core/librarySync'
import { Button, RevealMotion, Segments, Sheet, Toggle, useKit } from './kit'
import { Item, Group, row } from './phoneKit'
import { themes } from './desktopPalette'
import { previewLocalFile, exportLocalFile } from './libraryFiles'

const kinds: Record<LibraryKind, [string, string, LucideIcon]> = {
  bot: ['Bots', 'Bots', Bot],
  memory: ['记忆', 'Memories', Brain],
  knowledge: ['知识库', 'Knowledge', BookOpen],
  note: ['笔记', 'Notes', NotebookPen],
  source: ['知识库原件', 'Originals', FolderOpen],
  media: ['媒体', 'Media', Photo],
  preferences: ['外观和模型清单', 'Appearance & model list', Settings2],
  file: ['项目文件', 'Project files', FileText],
}
const size = (n: number) =>
  n < 1024
    ? n + ' B'
    : n < 1048576
      ? (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB'
      : (n / 1048576).toFixed(1) + ' MB'
const stamp = (n: number) => new Date(n).toLocaleString()
type Use = {
  connect?: () => void
  attach?: (name: string, body: string) => void
  memory?: string
  writeMemory?: (previous: string, next: string) => Promise<boolean>
}
type Request = { key?: string; device?: string; kind?: LibraryKind; setup?: boolean; memory?: boolean }
type Page = 'shelves' | 'library' | 'settings' | 'item' | 'changes' | 'compare' | 'edit' | 'memory' | 'confirm'
export function useLibrary(actions: Use = {}) {
  const [request, display] = useState<Request>()
  return {
    open: (host?: Host, kind?: LibraryKind, setup?: boolean) => {
      Keyboard.dismiss()
      display({ device: host ? libraryDevice(host) : undefined, kind, setup })
    },
    showItem: (device: string, key: string) => {
      Keyboard.dismiss()
      display({ device, key })
    },
    memory: () => display({ memory: true }),
    panel: request ? (
      <LibraryBrowser actions={actions} request={request} close={() => display(undefined)} />
    ) : null,
  }
}
// An inline device-only thumbnail avoids opening another app for a small image.
// Determine the MIME type from the local bytes, never a remote URL or HTML.
function LibraryThumbnail({ item }: { item: Snapshot }) {
  const [source, show] = useState<string>()
  const { c } = useKit()
  useEffect(() => {
    let current = true
    if (item.size > 4 * 1024 * 1024 || !/\.(png|webp|jpe?g|gif)$/i.test(item.name)) return
    void (async () => {
      let bytes = ''
      for await (const part of library.pages(item)) {
        if (!current || bytes.endsWith('=')) return
        bytes += part
      }
      const mime = bytes.startsWith('iVBORw0KGgo')
        ? 'png'
        : bytes.startsWith('/9j/')
          ? 'jpeg'
          : bytes.startsWith('R0lGOD')
            ? 'gif'
            : bytes.startsWith('UklGR')
              ? 'webp'
              : ''
      if (mime && current) show('data:image/' + mime + ';base64,' + bytes)
    })().catch(() => {})
    return () => {
      current = false
    }
  }, [item.blob])
  if (!source) return null
  return (
    <Image
      source={{ uri: source }}
      resizeMode="contain"
      accessibilityLabel={item.name}
      style={{ width: '100%', height: 218, borderRadius: corners.card, backgroundColor: c.surface }}
      onError={() => show(undefined)}
    />
  )
}

function LibraryBrowser({ request, actions, close }: { request: Request; actions: Use; close: () => void }) {
  const { c, t, reduceMotion, feedback, change } = useKit()
  const data = useSyncExternalStore(library.subscribe, library.snapshot)
  const devices = useSyncExternalStore(mobile.subscribe, mobile.snapshot)
  const hosts = new Map<string, Host>()
  for (const host of [...devices.hosts, ...(devices.routes ?? [])]) {
    const key = libraryDevice(host),
      old = hosts.get(key)
    if (!old || ((old.status !== 'online' || !old.full) && host.status === 'online' && host.full))
      hosts.set(key, host)
  }
  const ids = Array.from(new Set([...hosts.keys(), ...data.shelves.map((s) => s.device)]))
  const [device, pick] = useState(request.device ?? (ids.length === 1 ? ids[0] : ''))
  const h = hosts.get(device)
  const book = library.find(device) ?? (h ? library.shelf(h) : undefined)
  const online = !!h && h.status === 'online' && h.full && h.directoryReady !== false
  const [page, set] = useState<Page>(
    request.key
      ? book && recordOf(book, request.key)?.pending
        ? 'compare'
        : 'item'
      : request.memory
        ? 'memory'
        : !device
          ? 'shelves'
          : request.setup || (!book?.last && !book?.records.length && online)
            ? 'settings'
            : 'library',
  )
  const history = useRef<Page[]>([])
  const pastKeys = useRef<string[]>([])
  const [key, select] = useState(request.key ?? '')
  const opened = useRef({ blob: '', next: '' })
  const memoryAtOpen = useRef(actions.memory || '')
  const editVersion = useRef<Snapshot | undefined>(undefined)
  const [fragment, setFragment] = useState<{ id: string; text: string; next: boolean }>()
  const [saving, setSaving] = useState(false)
  const writeOrder = useRef(0)
  const [peek, peekAt] = useState(false)
  const [filter, choose] = useState<LibraryKind | undefined>(request.kind)
  const [form, configure] = useState<Settings>()
  const settings = form ?? book?.config
  const [draft, edit] = useState(request.memory ? actions.memory || '' : '')
  const [report, hint] = useState('')
  const [pending, working] = useState(false)
  const locked = useRef(false)
  const [revision, version] = useState(0)
  const [preview, scanned] = useState<SyncStats>()
  const [operation, ask] = useState<
    'remove' | 'forget' | 'merge' | 'copy' | 'push' | 'restore' | 'apply'
  >('remove')
  const [query, search] = useState('')
  const [found, hits] = useState<Snapshot[]>()
  const [limit, more] = useState(48)
  const [body, view] = useState<{ current: string; pending: string; from: string }>()
  const [part, showPart] = useState(0)
  const [compare, swap] = useState(-1)
  const rowData = book ? recordOf(book, key) : undefined
  const item = rowData?.current
  const incoming = rowData?.pending
  const pairedKind = item?.kind === 'bot' ? 'memory' : item?.kind === 'memory' ? 'bot' : undefined
  const pairedCopy = pairedKind && item?.botId && !rowData?.archived
    ? book?.records.find(
        (r) => !r.archived && r.current.kind === pairedKind && r.current.botId === item.botId,
      )?.current
    : undefined
  const text = !!item && item.kind !== 'source' && item.kind !== 'media'
  const activeReading = page === 'compare' && compare === 1 && incoming ? incoming : item
  const fragmentId = activeReading?.blob + '-' + part
  const readSection = text && !!activeReading && activeReading.size > maxEditableBytes
  const segment = fragment?.id === fragmentId ? fragment : undefined
  const paged = !!item && item.size > maxEditableBytes
  const stale =
    !!item &&
    !!opened.current.blob &&
    (opened.current.blob !== item.blob || opened.current.next !== (incoming?.blob ?? ''))
  const sync = data.working[device]
  const busy = pending || !!sync
  const local = book?.records ?? []
  const conflicts = book ? newcomers(book) : []
  const name = (k: LibraryKind) => t(kinds[k][0], kinds[k][1])
  const note = { fontSize: 13, lineHeight: 20, color: c.muted }
  const heading = { fontSize: 17, fontWeight: '600' as const, color: c.text }
  const field = {
    fontSize: 15,
    color: c.text,
    borderRadius: corners.field,
    backgroundColor: c.surface,
    padding: 14,
    lineHeight: 23,
  }
  const subhead = book?.label || h?.label || h?.machine || ''
  const go = (p: Page, replace = false) => {
    Keyboard.dismiss()
    if (!replace) {
      history.current.push(page)
      pastKeys.current.push(key)
    }
    feedback('select')
    set(p)
    peekAt(false)
    hint('')
    showPart(0)
    swap(-1)
    version((v) => v + 1)
  }
  const back = () => {
    const previous = history.current.pop()
    if (previous) {
      const originalKey = pastKeys.current.pop() ?? ''
      select(originalKey)
      const record = book && recordOf(book, originalKey)
      opened.current = { blob: record?.current.blob || '', next: record?.pending?.blob || '' }
      go(previous, true)
      if (page === 'settings') configure(undefined)
    } else if (page === 'settings' && book?.records.length) go('library', true)
    else close()
  }
  const open = (s: Snapshot) => {
    select(s.key)
    const changed = book && recordOf(book, s.key)?.pending
    opened.current = { blob: s.blob, next: changed?.blob || '' }
    go(changed ? 'compare' : 'item')
  }
  const finish = (action?: () => void) => {
    close()
    if (action) setTimeout(action, 240)
  }
  const act = async (fn: () => Promise<void>) => {
    if (locked.current) return
    locked.current = true
    working(true)
    hint('')
    try {
      await fn()
    } catch (e) {
      const code = e instanceof Error ? e.message : ''
      hint(
        code === 'STALE'
          ? t('版本有变化，请重新查看。', 'Version changed. Check again.')
          : code === 'OFFLINE'
            ? t('电脑已断开，本机内容仍可用。', 'Disconnected. Local content remains available.')
            : code === 'PREVIEW'
              ? t('此格式可先保存到文件。', 'Save this format to Files first.')
              : code === 'BUSY'
                ? t('同步正在进行。', 'Already syncing.')
                : code === 'SIZE'
                  ? t('内容较长，请分段使用或保存文件。', 'Use a section or save the file.')
                  : t(
                      '未完成。请检查连接、访问权限或可用空间。',
                      'Could not finish. Check connection, access and storage.',
                    ),
      )
    } finally {
      working(false)
      locked.current = false
    }
  }
  const confirm = (what: typeof operation) => {
    opened.current = { blob: item?.blob || '', next: incoming?.blob || '' }
    memoryAtOpen.current = actions.memory || ''
    ask(what)
    go('confirm')
  }
  useEffect(() => {
    void library.init().catch(() => {})
  }, [])
  useEffect(() => {
    if (!device && ids.length === 1 && page === 'shelves' && !history.current.length) {
      const target = hosts.get(ids[0]),
        saved = library.find(ids[0])
      pick(ids[0])
      set(
        target?.status === 'online' && target.full && !saved?.records.length && !saved?.last
          ? 'settings'
          : 'library',
      )
    }
  }, [ids.length, data.ready])
  useEffect(() => {
    let live = true
    if (!item || !text) {
      view(undefined)
      return
    }
    const from = item.blob + '|' + (incoming?.blob || '')
    if (body?.from === from) return
    view(undefined)
    Promise.all([
      !paged ? library.text(item) : Promise.resolve(''),
      incoming && incoming.size <= maxEditableBytes ? library.text(incoming) : Promise.resolve(''),
    ])
      .then(([current, pending]) => {
        if (live) view({ current, pending, from })
      })
      .catch(() => {
        if (live) hint(t('无法读取，请从电脑重新导入。', 'Cannot read this copy. Import again.'))
      })
    return () => {
      live = false
    }
  }, [item?.blob, incoming?.blob])
  useEffect(() => {
    if (!readSection || !activeReading) return
    let live = true
    void library
      .section(activeReading, part)
      .then(({ text, hasNext }) => {
        if (live) setFragment({ id: fragmentId, text, next: hasNext })
      })
      .catch(() => {
        if (live) hint(t('无法读取这一段', 'Unable to read this section'))
      })
    return () => {
      live = false
    }
  }, [readSection, fragmentId])
  useEffect(() => {
    hits(undefined)
    more(48)
    if (!query.trim() || !book) return
    let live = true
    const timer = setTimeout(
      () =>
        void library
          .search(
            book.records.map((r) => r.current),
            query,
            () => live,
          )
          .then((res) => {
            if (live) hits(res)
          })
          .catch(() => {
            if (live) hint(t('搜索失败', 'Search failed'))
          }),
      180,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, book?.records])
  const modify = (patch: Partial<Settings>) => {
    if (!settings || !h) return
    const next = { ...settings, ...patch }
    if (!next.kinds.length) {
      next.auto = false
      if (patch.auto) hint(t('请先勾选要同步的资料', 'Choose what to sync first'))
    } else hint('')
    configure(next)
    scanned(undefined)
    peekAt(false)
    const seq = ++writeOrder.current
    setSaving(true)
    // A switch takes effect even when Android Back dismisses the sheet immediately.
    void library
      .configure(h, next, patch.auto === true)
      .then(() => {
        if (seq === writeOrder.current && next.auto && patch.auto && online) {
          history.current = []
          pastKeys.current = []
          configure(undefined)
          go('library', true)
        }
      })
      .catch(() => {
        if (seq === writeOrder.current) {
          configure(undefined)
          hint(t('未能保存，本次修改未生效', 'Could not save changes'))
        }
      })
      .finally(() => {
        if (seq === writeOrder.current) setSaving(false)
      })
  }
  const run = async (setup = false) => {
    if (!h || !book || !settings) return
    if (setup) {
      await library.configure(h, settings, false)
      configure(undefined)
      history.current = []
      pastKeys.current = []
      go('library', true)
    }
    const result = await library.sync(h)
    if (result.cancelled) hint(t('已停止，完成的内容仍在本机。', 'Stopped. Completed items were kept.'))
    else if (!result.issues.length && !result.pending)
      hint(
        result.added || result.changed
          ? t('已保存到手机', 'Saved on this device')
          : t('已是最新', 'Up to date'),
      )
  }
  const resolve = async (which: Resolution) => {
    if (!item || !incoming) return
    await library.resolve(device, item.key, which, incoming.blob, item.blob)
    const latest = library.find(device)
    if (history.current.at(-1) === 'changes' && latest && !newcomers(latest).length) {
      // There is no list left to review. Resume the caller with its filter and search intact.
      history.current.pop()
      pastKeys.current.pop()
    }
    back()
    hint(
      {
        append: t('已追加新内容', 'New lines appended'),
        keep: t('已保留当前版本', 'Kept current version'),
        both: t('已保留两份副本', 'Both versions kept'),
        replace: t('已采用电脑新版', 'Using desktop version'),
      }[which],
    )
  }
  const issues = (list: Reading[]) => {
    const upgrade = list.filter((x) => x.issue === 'upgrade')
    const rest = list.filter((x) => x.issue !== 'upgrade')
    return (
      <>
        {!!upgrade.length && (
          <Text style={note}>
            {t('电脑端需更新才可导入', 'Update desktop to import') +
              ' ' +
              upgrade.map((x) => name(x.kind)).join('、')}
          </Text>
        )}
        {!!rest.length && (
          <Text style={{ ...note, color: c.warning }}>
            {t('稍后重试', 'Retry later') +
              ' · ' +
              rest
                .slice(0, 3)
                .map((x) => x.name || name(x.kind))
                .join('、') +
              (rest.length > 3 ? ' …' : '')}
          </Text>
        )}
      </>
    )
  }
  const names: Record<Page, string> = {
    shelves: t('本机资料', 'On this device'),
    library: t('本机资料', 'On this device'),
    item: item?.name || t('详情', 'Details'),
    changes: t('待确认的修改', 'Review changes'),
    compare: item?.name || t('版本对比', 'Versions'),
    settings: t('从电脑同步', 'Sync from computer'),
    edit: t('编辑本机副本', 'Edit local copy'),
    memory: t('手机记忆', 'Phone memory'),
    confirm: t('确认操作', 'Review'),
  }
  const button = (label: string, onPress: () => void, icon?: LucideIcon) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        row,
        { minHeight: 44, gap: 6, paddingHorizontal: 4, opacity: pressed ? 0.5 : 1 },
      ]}
    >
      {icon && React.createElement(icon, { color: c.accent, size: 17 })}
      <Text numberOfLines={1} style={{ fontSize: 14, color: c.accent, fontWeight: '500', flexShrink: 1 }}>
        {label}
      </Text>
    </Pressable>
  )
  const footer = () => {
    if (sync)
      return (
        <View style={{ gap: 6 }}>
          <View style={[row, { justifyContent: 'space-between' }]}>
            <Text style={{ ...note, flex: 1 }} numberOfLines={1}>
              {sync.stage === 'scan'
                ? t('正在检查', 'Checking') + ' ' + (sync.kind ? name(sync.kind) : '')
                : sync.at + ' / ' + sync.total + '  ' + sync.name}
            </Text>
            {button(t('停止', 'Stop'), () => library.cancel(device), X)}
          </View>
          <View style={{ height: 4, backgroundColor: c.border, borderRadius: corners.pill, overflow: 'hidden' }}>
            <View
              style={{
                height: 4,
                backgroundColor: c.accent,
                width: sync.total ? ((((sync.at - 0.5) / sync.total) * 100 + '%') as any) : '8%',
              }}
            />
          </View>
        </View>
      )
    return null
  }
  const entry = (r: RecordFile) => {
    const f = r.current
    return (
      <Item
        key={f.key}
        icon={kinds[f.kind][2]}
        title={f.name}
        sub={[
          f.group,
          size(f.size),
          r.archived
            ? t('本机副本', 'Copy')
            : f.edited
              ? t('本机已编辑', 'Edited')
              : f.appended
                ? t('已追加', 'Appended')
                : null,
        ]
          .filter(Boolean)
          .join(' · ')}
        right={
          r.pending ? (
            <Text style={{ color: c.warning, fontSize: 13 }}>{t('有新版', 'Review')}</Text>
          ) : undefined
        }
        onPress={() => open(f)}
      />
    )
  }
  const selected = local.filter(
    (r) =>
      (!filter || r.current.kind === filter) &&
      (!query.trim() || found?.some((x) => x.blob === r.current.blob)),
  )
  const toggle = (value: boolean, fn: () => void) => <Toggle value={value} onValueChange={fn} />
  const fresh = (input?: Host) => {
    const id = input ? libraryDevice(input) : device
    configure(input ? library.shelf(input).config : book?.config)
    scanned(undefined)
    pick(id)
    go('settings')
  }
  const kindsInUse = libraryKinds.filter((k) => k === filter || local.some((r) => r.current.kind === k))
  const readyBody = body?.from === item?.blob + '|' + (incoming?.blob || '') ? body : undefined
  const chunk = paged ? (segment?.text ?? '') : textSection(readyBody?.current ?? '', part)
  const long = paged || (readyBody?.current.length ?? 0) > sectionSize
  const onDevice = book?.last
    ? t('上次同步 ', 'Last sync ') +
      new Date(book.last).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
    : t('尚未同步', 'Not yet synced')
  const pendingChange = page === 'compare' && !!incoming
  const changes = React.useMemo(
    () =>
      pendingChange && text && item && !paged && incoming && incoming.size <= maxEditableBytes && readyBody
        ? compareText(readyBody.current, readyBody.pending)
        : undefined,
    [pendingChange, readyBody, paged, text],
  )
  const comparison = compare >= 0 ? compare : changes ? 2 : 0

  function shelf() {
    if (!book) return null
    return (
      <>
        <View style={[row, { gap: 12, marginBottom: 11 }]}>
          <View
            style={{
              width: 44,
              height: 44,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: c.soft,
              borderRadius: corners.field,
            }}
          >
            <Monitor color={c.accent} size={23} />
            <View
              style={{
                position: 'absolute',
                bottom: 1,
                right: 1,
                borderColor: c.bg,
                borderWidth: 2,
                width: 12,
                height: 12,
                borderRadius: corners.pill,
                backgroundColor: online ? c.success : c.strong,
              }}
            />
          </View>
          <Pressable accessibilityRole="button" style={{ flex: 1, gap: 3 }} onPress={() => go('shelves')}>
            <View style={[row, { gap: 6 }]}>
              <Text numberOfLines={1} style={[heading, { flexShrink: 1 }]}>
                {subhead}
              </Text>
              <ChevronDown color={c.muted} size={15} />
            </View>
            <Text numberOfLines={1} style={note}>
              {online
                ? book.config.auto
                  ? t('自动同步', 'Auto sync')
                  : t('已连接', 'Connected')
                : t('离线可用', 'Offline')}{' '}
              · {local.length} {t('项', 'items')} · {size(sizeOf(book))}
            </Text>
          </Pressable>
          {h && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('同步设置', 'Sync settings')}
              onPress={() => fresh()}
              style={({ pressed }) => ({
                width: 44,
                height: 44,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: pressed ? c.border : c.surface,
                borderRadius: corners.card,
              })}
            >
              <Settings2 color={c.text} size={21} />
            </Pressable>
          )}
        </View>
        {online && !sync && (
          <View style={[row, { gap: 8, justifyContent: 'space-between', marginBottom: 6 }]}>
            <Text numberOfLines={1} style={[note, { flex: 1 }]}>
              {onDevice}
            </Text>
            {button(
              book.last ? t('立即同步', 'Sync now') : t('开始同步', 'Set up sync'),
              () => (book.last ? void act(() => run()) : fresh()),
              RefreshCw,
            )}
          </View>
        )}
        {h?.status === 'online' && !h.full && (
          <Text style={note}>{t('此连接未获完整资料访问权限。', 'This connection has limited access.')}</Text>
        )}
        {h &&
          !online &&
          h.status !== 'online' &&
          button(
            t('重新连接', 'Reconnect'),
            () => {
              void mobile.retry(h.key).catch(() => hint(t('暂时无法连接', 'Unavailable')))
            },
            RefreshCw,
          )}
        {!!book.stats?.issues.length && <View style={{ marginBottom: 12 }}>{issues(book.stats.issues)}</View>}
        {!!conflicts.length && (
          <Group>
            <Item
              title={t('有修改待确认', 'Review changes')}
              sub={t('保留手机当前版本，直到你处理。', 'Your local copies are unchanged.')}
              value={String(conflicts.length)}
              icon={Layers}
              onPress={() => go('changes')}
            />
          </Group>
        )}
        {local.length > 0 ? (
          <>
            <View
              style={[
                row,
                { backgroundColor: c.surface, paddingHorizontal: 14, borderRadius: corners.pill, gap: 10, minHeight: 46 },
              ]}
            >
              <Search color={c.muted} size={18} />
              <TextInput
                style={{ color: c.text, fontSize: 15, flex: 1, minHeight: 42, paddingVertical: 6 }}
                value={query}
                onChangeText={search}
                placeholderTextColor={c.muted}
                placeholder={t('搜索标题和正文', 'Search titles and contents')}
                autoCorrect={false}
              />
              {!!query && (
                <Pressable accessibilityRole="button" onPress={() => search('')} hitSlop={12}>
                  <X size={16} color={c.muted} />
                </Pressable>
              )}
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ marginVertical: 12 }}
              contentContainerStyle={{ gap: 8 }}
            >
              {[undefined, ...kindsInUse].map((k) => (
                <Pressable
                  key={k || 'all'}
                  accessibilityRole="button"
                  accessibilityState={{ selected: filter === k }}
                  onPress={() => {
                    choose(k)
                    more(48)
                    feedback('select')
                  }}
                  style={[
                    row,
                    {
                      paddingHorizontal: 14,
                      minHeight: 37,
                      backgroundColor: k === filter ? c.text : c.surface,
                      borderRadius: corners.pill,
                    },
                  ]}
                >
                  <Text style={{ color: k === filter ? c.bg : c.secondary, fontSize: 13.5, fontWeight: '500' }}>
                    {k ? name(k) : t('全部', 'All')}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
            {query.trim() && found === undefined ? (
              <ActivityIndicator color={c.accent} />
            ) : selected.length ? (
              <Group>
                {selected.slice(0, limit).map(entry)}
                {limit < selected.length && (
                  <Item
                    title={t('显示更多', 'Show more')}
                    value={String(selected.length - limit)}
                    onPress={() => more(limit + 48)}
                  />
                )}
              </Group>
            ) : (
              <Text style={note}>{t('没有匹配的资料', 'No matching items')}</Text>
            )}
          </>
        ) : !sync ? (
          <View style={{ paddingTop: 27, gap: 14, alignItems: 'center' }}>
            <HardDrive color={c.strong} size={34} />
            <Text style={heading}>{t('还没有本机副本', 'No local copies')}</Text>
            <Text style={note}>
              {t('同步后，断开电脑也能打开和搜索。', 'Read and search offline after syncing.')}
            </Text>
          </View>
        ) : null}
        {!h &&
          book.blocked.length > 0 &&
          button(t('重新接收已移除的资料', 'Restore excluded items'), () => confirm('restore'), RefreshCw)}
        {!h &&
          data.shelves.some((s) => s.device === device) &&
          button(t('清除此电脑的本机副本', 'Remove local copies'), () => confirm('forget'), Trash2)}
      </>
    )
  }
  function config() {
    if (!settings || !h || !book) return null
    const help: Partial<Record<LibraryKind, string>> = {
      memory: t('全局和各个 Bot 的记忆分开保存', 'Global and Bot memories stay separate'),
      knowledge: t('离线可读、可搜索的正文', 'Searchable offline text'),
      file: t('只更新你在项目里保存过的文件', 'Only files you saved from projects'),
      source: t('包含原始文件，可能较大', 'Original documents may be large'),
      preferences: t('不含密钥、登录信息或权限', 'No credentials or permissions'),
    }
    return (
      <>
        <View style={[row, { gap: 11, marginBottom: 12 }]}>
          <Monitor size={24} color={c.secondary} />
          <Text style={{ ...heading, flex: 1 }} numberOfLines={1}>
            {subhead}
          </Text>
          <ArrowDownToLine size={16} color={c.muted} />
          <Smartphone size={21} color={c.secondary} />
        </View>
        <Group>
          <Item
            icon={RefreshCw}
            title={t('自动同步', 'Automatic sync')}
            sub={t('连上电脑后自动更新，离线也能看', 'Sync on connection and read offline')}
            onPress={() => modify({ auto: !settings.auto })}
            right={toggle(settings.auto, () => modify({ auto: !settings.auto }))}
          />
        </Group>
        <View style={[row, { justifyContent: 'space-between' }]}>
          <Text style={note}>{t('保存到手机', 'Save to phone')}</Text>
          {button(
            settings.kinds.length === libraryKinds.length
              ? t('取消全选', 'Select none')
              : t('全选', 'Select all'),
            () => modify({ kinds: settings.kinds.length === libraryKinds.length ? [] : [...libraryKinds] }),
          )}
        </View>
        <Group>
          {libraryKinds.map((k) => {
            const on = settings.kinds.includes(k)
            return (
              <Item
                key={k}
                icon={kinds[k][2]}
                title={name(k)}
                sub={help[k]}
                onPress={() =>
                  modify({ kinds: on ? settings.kinds.filter((v) => v !== k) : [...settings.kinds, k] })
                }
                right={
                  <View
                    style={{
                      borderWidth: on ? 0 : 1.25,
                      borderColor: c.strong,
                      backgroundColor: on ? c.accent : 'transparent',
                      width: 21,
                      height: 21,
                      borderRadius: corners.icon,
                      justifyContent: 'center',
                      alignItems: 'center',
                    }}
                  >
                    {on && <Check color={c.onAccent} size={15} strokeWidth={2.5} />}
                  </View>
                }
              />
            )
          })}
        </Group>
        <Text style={{ ...note, marginBottom: 9 }}>
          {t('电脑内容有修改时', 'When the desktop version changes')}
        </Text>
        <Segments
          items={[t('每次询问', 'Ask'), t('用电脑新版', 'Replace'), t('保留当前', 'Keep')]}
          index={['ask', 'replace', 'keep'].indexOf(settings.policy)}
          variant="pill"
          noMargin
          onChange={(index) => modify({ policy: (['ask', 'replace', 'keep'] as const)[index] })}
        />
        <Text style={{ ...note, marginTop: 9, marginBottom: 12 }}>
          {t(
            '手机编辑过的内容始终先问。电脑上删除文件不会删除这里的副本。',
            'Edits are reviewed first. Desktop deletions never erase local copies.',
          )}
        </Text>
        {settings.kinds.includes('memory') && (
          <Group>
            <Item
              title={t('记忆只追加', 'Append memories')}
              icon={Brain}
              sub={t(
                '同一来源只加新行。不会改写手机助手记忆。',
                'Add new lines to each source. Phone memory stays separate.',
              )}
              right={toggle(settings.append, () => modify({ append: !settings.append }))}
              onPress={() => modify({ append: !settings.append })}
            />
          </Group>
        )}
        {saving && <ActivityIndicator color={c.accent} />}
        {book.blocked.length > 0 &&
          button(t('重新接收已移除的资料', 'Restore excluded items'), () => confirm('restore'), RefreshCw)}
        {!!book.records.length && (
          <Pressable
            disabled={busy}
            accessibilityRole="button"
            onPress={() => confirm('forget')}
            style={[row, { minHeight: 48, gap: 8 }]}
          >
            <Trash2 color={c.danger} size={17} />
            <Text style={{ fontSize: 14, color: c.danger }}>
              {t('清除此电脑的本机副本', 'Remove local copies')}
            </Text>
          </Pressable>
        )}
      </>
    )
  }
  function configFooter() {
    if (page !== 'settings' || !settings || !h || !book) return
    const available = online && settings.kinds.length > 0
    return (
      <View
        style={{
          paddingHorizontal: 18,
          paddingTop: 9,
          paddingBottom: 10,
          borderTopWidth: 0.5,
          borderTopColor: c.border,
          backgroundColor: c.bg,
        }}
      >
        {peek && preview && (
          <View style={{ gap: 5, paddingBottom: 8 }}>
            <Text style={heading}>
              {t('新增', 'New')} {preview.added}　{t('更新', 'Updates')} {preview.changed}　
              {t('待确认', 'Review')} {preview.pending}
            </Text>
            <Text style={note}>
              {t('未变或保留', 'Unchanged or kept')} {preview.skipped} · {t('已知大小', 'Known size')}{' '}
              {size(preview.bytes)}
            </Text>
            {issues(preview.issues)}
          </View>
        )}
        <View style={[row, { gap: 10 }]}>
          {available && (
            <Button
              label={peek ? t('收起预览', 'Hide preview') : t('预览变化', 'Preview')}
              variant="secondary"
              disabled={busy || saving}
              onPress={() => {
                if (peek) peekAt(false)
                else
                  void act(async () => {
                    const result = await library.preview(h, settings.kinds)
                    scanned(planStats({ ...book, config: settings }, result))
                    peekAt(true)
                  })
              }}
            />
          )}
          <View style={{ flex: 1 }}>
            <Button
              label={!available ? t('完成', 'Done') : t('立即同步', 'Sync now')}
              busy={pending || saving}
              disabled={busy || saving}
              onPress={() => {
                if (!available) back()
                else void act(() => run(true))
              }}
            />
          </View>
        </View>
      </View>
    )
  }
  function detail() {
    if (!item || !rowData) return null
    const use = pendingChange && compare === 1 ? incoming : item
    const bodyText = pendingChange && compare === 1 ? readyBody?.pending : readyBody?.current
    const section = readSection ? segment?.text : textSection(bodyText ?? '', part)
    const pages = Math.ceil(
      (readSection ? (use.offsets?.[use.offsets.length - 1] ?? 0) : (bodyText?.length ?? 0)) / sectionSize,
    )
    const useLong = readSection || pages > 1
    const diff = !!changes && comparison === 2
    const rawLines = use.kind === 'file' && !readSection && section ? section.split(/\r?\n/) : undefined
    const offset = part && bodyText ? bodyText.slice(0, part * sectionSize).split('\n').length - 1 : 0
    return (
      <>
        {pendingChange ? (
          <View style={{ gap: 10, marginBottom: 14 }}>
            <Segments
              variant="pill"
              noMargin
              items={[
                t('当前副本', 'Current'),
                t('电脑新版', 'New version'),
                ...(changes ? [t('变化', 'Changes')] : []),
              ]}
              index={comparison}
              onChange={(i) => {
                swap(i)
                showPart(0)
              }}
            />
          </View>
        ) : null}
        {!diff && (
          <View style={[row, { gap: 6, marginBottom: 10 }]}>
            <Text numberOfLines={2} style={{ ...note, flex: 1 }}>
              {use.group + '  ·  ' + size(use.size) + '\n' + stamp(use.date)}
            </Text>
            {button(
              t('保存文件', 'Export'),
              () =>
                void act(async () => {
                  await exportLocalFile(use)
                  hint(t('已保存', 'Saved'))
                }),
              ArrowDownToLine,
            )}
          </View>
        )}
        {!pendingChange && (
          <>
            {text && readyBody && (
              <Group>
                {!paged && pairedCopy && (
                  <Item
                    icon={pairedCopy.kind === 'memory' ? Brain : Bot}
                    title={pairedCopy.kind === 'memory'
                      ? t('查看电脑 Bot 记忆', 'Desktop Bot memory')
                      : t('查看对应 Bot', 'View matching Bot')}
                    sub={pairedCopy.name}
                    onPress={() => open(pairedCopy)}
                  />
                )}
                {!paged && item.kind === 'memory' && actions.writeMemory && !item.botId && (
                  <Item
                    icon={Brain}
                    title={t('追加到手机记忆', 'Append to phone memory')}
                    onPress={() => confirm('merge')}
                  />
                )}
                {item.kind === 'preferences' && item.group === '界面设置' && (
                  <Item
                    icon={Settings2}
                    title={t('应用外观', 'Apply appearance')}
                    onPress={() => confirm('apply')}
                  />
                )}
                {actions.attach && !!chunk.trim() && (
                  <Item
                    icon={Plus}
                    title={long ? t('将本段加入对话', 'Attach section') : t('加入对话', 'Attach to chat')}
                    onPress={() =>
                      finish(() => actions.attach?.(item.name + (long ? ' · ' + (part + 1) : ''), chunk))
                    }
                  />
                )}
                {!paged && ['memory', 'note', 'bot'].includes(item.kind) && (
                  <Item
                    icon={NotebookPen}
                    title={t('编辑本机副本', 'Edit local copy')}
                    onPress={() => {
                      editVersion.current = item
                      edit(readyBody.current)
                      go('edit')
                    }}
                  />
                )}
                {!paged && online && h?.writable && item.kind === 'note' && (
                  <Item
                    icon={ArrowUpFromLine}
                    title={t('在电脑上另存为新笔记', 'Send as a new note')}
                    onPress={() => confirm('copy')}
                  />
                )}
                {!paged &&
                  online &&
                  h?.writable &&
                  item.kind === 'memory' &&
                  item.botId &&
                  !rowData.archived && (
                    <Item
                      icon={ArrowUpFromLine}
                      title={t('追加到电脑 Bot 记忆', 'Append to desktop Bot memory')}
                      onPress={() => confirm('push')}
                    />
                  )}
              </Group>
            )}
          </>
        )}
        {diff ? (
          <LocalCode lines={changes} changes />
        ) : text ? (
          readyBody && (!readSection || segment) ? (
            <View style={{ gap: 10 }}>
              {useLong && (
                <View style={[row, { gap: 8, justifyContent: 'space-between' }]}>
                  {part > 0 ? (
                    button(t('上一段', 'Previous'), () => showPart((i) => Math.max(i - 1, 0)))
                  ) : (
                    <View style={{ width: 48 }} />
                  )}
                  <Text style={note}>
                    {part + 1}
                    {pages ? ' / ' + pages : ''}
                  </Text>
                  {(readSection ? segment?.next : part + 1 < pages) ? (
                    button(t('下一段', 'Next'), () => showPart((i) => i + 1))
                  ) : (
                    <View style={{ width: 48 }} />
                  )}
                </View>
              )}
              {rawLines && rawLines.length <= 240 ? (
                <LocalCode
                  lines={rawLines.map((text, i) => ({ text, right: offset + i + 1, mark: ' ' as const }))}
                />
              ) : (
                <Text selectable style={{ color: c.text, fontSize: 15.5, lineHeight: 25 }}>
                  {section || t('暂无正文', 'Empty document')}
                </Text>
              )}
            </View>
          ) : (
            <ActivityIndicator color={c.accent} />
          )
        ) : (
          <View style={{ gap: 12 }}>
            <LibraryThumbnail key={use.blob} item={use} />
            <Button
              icon={FolderOpen}
              label={t('打开本机文件', 'Open local file')}
              disabled={busy}
              onPress={() => void act(() => previewLocalFile(use))}
            />
          </View>
        )}
        {pendingChange && (
          <View style={{ gap: 10, marginTop: 18 }}>
            <Text style={note}>
              {t(
                '只更新手机副本，电脑原件保留。',
                'Choose which copy to keep here. This never changes the desktop.',
              )}
            </Text>
            <Group>
              {(
                [
                  ...(!paged &&
                  incoming.size <= maxEditableBytes &&
                  (item.kind === 'memory' || item.kind === 'note')
                    ? ['append' as const]
                    : []),
                  'both',
                  'keep',
                  'replace',
                ] as Resolution[]
              ).map((which) => (
                <Item
                  key={which}
                  title={
                    {
                      append: t('只追加新内容', 'Append new lines'),
                      keep: t('保留当前版本', 'Keep current'),
                      both: t('两份都留', 'Keep both'),
                      replace: t('用电脑新版替换', 'Use desktop version'),
                    }[which]
                  }
                  color={which === 'replace' ? c.warning : undefined}
                  disabled={busy}
                  onPress={() => void act(() => resolve(which))}
                />
              ))}
            </Group>
          </View>
        )}
        {!pendingChange && (
          <View style={{ marginTop: 16 }}>
            {button(t('从手机移除', 'Remove from phone'), () => confirm('remove'), Trash2)}
          </View>
        )}
      </>
    )
  }
  function confirmation() {
    const oldMemory = memoryAtOpen.current
    const merging = operation === 'merge'
    const merged = appendMemory(oldMemory, readyBody?.current || '')
    const info = {
      forget: [
        t('清除此电脑的本机资料？', 'Remove local library?'),
        t(
          '未导出的手机修改和待确认的版本也会移除。电脑原件和手机记忆会保留。',
          'Local edits and pending versions will be removed. Desktop originals and phone memory are kept.',
        ),
      ],
      remove: [
        t('从本机移除这份资料？', 'Remove this local copy?'),
        t(
          '本机改动也会移除，后续自动同步会跳过它。电脑原件保留。',
          'Removes local changes and skips future imports. Desktop is unaffected.',
        ),
      ],
      restore: [
        t('恢复同步已移除的项目？', 'Restore sync for removed items?'),
        t('下次同步会重新下载。', 'The next sync will fetch them again.'),
      ],
      merge: [
        t('将新内容追加到手机记忆？', 'Append to phone memory?'),
        t(
          '不会覆盖现有文字。之后手机上的对话模型会收到这部分内容。',
          'Existing text stays. Future phone chats can share this memory with your model.',
        ),
      ],
      copy: [
        t('向电脑发送新笔记？', 'Send a new note?'),
        t('在电脑笔记里新建一份，原笔记不变。', 'Creates a separate note on the computer.'),
      ],
      push: [
        t('向电脑 Bot 追加新行？', 'Append to desktop Bot?'),
        t(
          '只向对应 Bot 写入本机副本中的新行。若电脑同时更改，会停止写入。',
          'Adds new lines only to the matching Bot. Stops if the original changes during the write.',
        ),
      ],
      apply: [
        t('应用电脑外观？', 'Apply appearance?'),
        t('仅应用手机支持的主题和皮肤。', 'Only supported themes and skins are applied.'),
      ],
    }[operation]
    const danger = operation === 'remove' || operation === 'forget'
    const identical = merging && merged === oldMemory
    const tooLong = merging && merged.length > 12000
    return (
      <View style={{ gap: 14 }}>
        <Text style={heading}>{info[0]}</Text>
        <Text style={{ ...note, fontSize: 14, lineHeight: 22 }}>{info[1]}</Text>
        {!danger && operation !== 'restore' && (
          <Text selectable numberOfLines={12} style={field}>
            {merging ? merged.slice(oldMemory.length).trim() : readyBody?.current}
          </Text>
        )}
        {identical && <Text style={note}>{t('没有可追加的新内容', 'Nothing new to add')}</Text>}
        {tooLong && (
          <Text style={{ ...note, color: c.warning }}>
            {t(
              '超过常驻容量，请先编辑本机副本或将一段加入对话。原文会保留。',
              'Too long. Edit the copy or attach a section. The original is preserved.',
            )}
          </Text>
        )}
        <Button
          label={danger ? t('移除', 'Remove') : t('确认', 'Confirm')}
          variant={danger ? 'danger' : 'primary'}
          busy={pending}
          disabled={busy || identical || tooLong}
          onPress={() =>
            void act(async () => {
              if (operation === 'forget') {
                await library.forget(device)
                close()
                return
              }
              if (operation === 'restore') {
                await library.restore(device)
                back()
                return
              }
              if (!item) return
              if (operation === 'remove') {
                await library.remove(device, item.key, opened.current.blob)
                select('')
                history.current = []
                pastKeys.current = []
                go('library', true)
                return
              }
              if (!readyBody || stale) throw Error('STALE')
              switch (operation) {
                case 'merge':
                  if (!(await actions.writeMemory?.(memoryAtOpen.current, merged))) throw Error('STALE')
                  break
                case 'copy':
                  if (!h || !online) throw Error('OFFLINE')
                  await mobile.copyNote(h.key, item.name + ' · ' + t('手机副本', 'Mobile'), readyBody.current)
                  break
                case 'push': {
                  if (!h || !online || !item.botId) throw Error('OFFLINE')
                  const remote = await mobile.memory(h.key, item.botId)
                  const next = appendMemory(remote.content, readyBody.current)
                  if (next !== remote.content)
                    await mobile.saveMemory(h.key, item.botId, { content: next, signature: remote.signature })
                  break
                }
                case 'apply': {
                  const v = JSON.parse(readyBody.current)
                  const theme = ['light', 'dark', 'system'].includes(v.theme) ? v.theme : undefined
                  const skin = themes.find((item) => item.id === v.color)?.id
                  if (!theme && !skin) throw Error('PREVIEW')
                  change({ ...(theme ? { theme } : {}), ...(skin ? { skin } : {}) })
                }
              }
              back()
              hint(t('已完成', 'Done'))
            })
          }
        />
        <Button label={t('取消', 'Cancel')} variant="plain" onPress={back} />
      </View>
    )
  }
  function content() {
    if (!data.ready)
      return data.failure ? (
        <Button label={t('重新读取', 'Try again')} onPress={() => void act(() => library.init())} />
      ) : (
        <ActivityIndicator />
      )
    if (page === 'shelves')
      return (
        <>
          {ids.length > 0 ? (
            <Group>
              {ids.map((id) => {
                const host = hosts.get(id),
                  s = library.find(id)
                return (
                  <Item
                    icon={Monitor}
                    title={host?.label || s?.label || t('电脑', 'Computer')}
                    key={id}
                    sub={
                      host?.status === 'online' ? t('已连接', 'Connected') : t('离线副本', 'Offline library')
                    }
                    value={s ? String(s.records.length) : undefined}
                    onPress={() => {
                      pick(id)
                      search('')
                      choose(request.kind)
                      select('')
                      go(s?.last || !host || host.status !== 'online' ? 'library' : 'settings')
                    }}
                  />
                )
              })}
            </Group>
          ) : (
            <View style={{ gap: 12, paddingVertical: 36, alignItems: 'center' }}>
              <Layers size={32} color={c.accent} />
              <Text style={heading}>{t('把电脑资料带到手机', 'Bring your library along')}</Text>
              <Text style={note}>{t('连接后同步，断开后也能查阅。', 'Sync once and read offline.')}</Text>
            </View>
          )}
          {actions.connect && (
            <Button
              icon={Plus}
              label={t('连接电脑', 'Connect a computer')}
              onPress={() => finish(actions.connect)}
            />
          )}
        </>
      )
    if (page === 'settings') return config()
    if (page === 'changes')
      return conflicts.length ? (
        <Group>{conflicts.map(entry)}</Group>
      ) : (
        <Text style={note}>{t('已处理所有修改', 'All changes reviewed')}</Text>
      )
    if ((page === 'confirm' || page === 'compare') && stale)
      return (
        <View style={{ gap: 10 }}>
          <Text style={heading}>{t('内容已更新', 'Content updated')}</Text>
          <Button
            label={t('重新查看', 'Review again')}
            onPress={() => {
              if (!item) {
                back()
                return
              }
              opened.current = { blob: item.blob, next: incoming?.blob || '' }
              if (page === 'confirm') back()
              else go(incoming ? 'compare' : 'item', true)
            }}
          />
        </View>
      )
    if (page === 'confirm') return confirmation()
    if (page === 'edit' || page === 'memory') {
      const memory = page === 'memory'
      return (
        <View style={{ gap: 12 }}>
          {memory && (
            <Text style={note}>
              {t(
                '用于手机对话，与电脑记忆分开。请勿填写敏感信息。',
                'For phone chats only. Avoid sensitive information.',
              )}
            </Text>
          )}
          <TextInput
            multiline
            value={draft}
            placeholder={t('写点什么…', 'Write something…')}
            placeholderTextColor={c.muted}
            onChangeText={edit}
            style={{ ...field, minHeight: 210, maxHeight: 320, textAlignVertical: 'top' }}
            maxLength={memory ? 12000 : undefined}
          />
          <Button
            label={t('保存', 'Save')}
            disabled={busy}
            onPress={() =>
              void act(async () => {
                if (memory) {
                  if (!(await actions.writeMemory?.(memoryAtOpen.current, draft))) throw Error('STALE')
                  close()
                  return
                }
                if (item) {
                  if (!editVersion.current) throw Error('STALE')
                  await library.edit(device, editVersion.current, draft)
                  back()
                }
              })
            }
          />
        </View>
      )
    }
    if (page === 'compare' || page === 'item') return detail()
    return shelf()
  }
  const canBack = history.current.length > 0 || (page === 'settings' && book?.records.length)
  return (
    <Sheet
      tall
      title={names[page]}
      close={close}
      onBack={canBack ? back : undefined}
      pageKey={revision}
      footer={configFooter()}
      toolbar={
        !!report || !!sync || pending ? (
          <View style={{ paddingHorizontal: 18 }}>
            <View style={[row, { gap: 12 }]}>
              {!!report && (
                <Text style={{ ...note, color: c.accent, flex: 1, paddingVertical: 8 }}>{report}</Text>
              )}
              {pending && !sync && <ActivityIndicator size="small" color={c.accent} />}
            </View>
            {footer()}
          </View>
        ) : undefined
      }
    >
      <RevealMotion key={revision} animate reduce={reduceMotion} offset={4} duration={165}>
        <View style={{ paddingHorizontal: 18, paddingTop: 12, gap: 4 }}>{content()}</View>
      </RevealMotion>
    </Sheet>
  )
}
