import { corners } from './corners'
import { isSwitchingRuntime, subscribeOptimisticRuntime } from './localStability'
import { chatFrame, editorHeight } from './chatLayout'
import { ComposerHint } from './composerHint'
import { ComputerEditorRow } from './computerChat'
import { routesOf } from '../core/devices'
import {
  createContext,
  memo,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ElementRef,
  type ReactNode,
} from 'react'
import {
  ActivityIndicator,
  Animated,
  Image,
  Keyboard,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native'
import { FocusablePressable as Pressable } from './gestures'
import {
  ArrowUp,
  AtSign,
  Blocks,
  Camera,
  CircleStop,
  CornerUpLeft,
  Check,
  ChevronDown,
  ClipboardPaste,
  Copy,
  FileCode,
  FileText,
  Folder,
  FolderGit2,
  History,
  Images,
  ListPlus,
  MessageSquare,
  MessageSquareQuote,
  Mic,
  Plus,
  Slash,
  Square,
  Stars,
  Terminal,
  X,
  Zap,
} from 'lucide-react-native'
import * as Picker from 'expo-image-picker'
import * as DocumentPicker from 'expo-document-picker'
import * as Clipboard from 'expo-clipboard'
import { File, Paths } from 'expo-file-system'
import { useFocusEffect, useIsFocused } from '@react-navigation/native'
import { usePageBack } from './usePageBack'
import {
  ATTACHMENT_ENCODED_CAP,
  clipboardImageToUpload,
  createDismissWaiter,
  encodePickedFiles,
  encodedUploadsBytes,
  formatAttachmentError,
  isCacheUri,
  normalizePickedDocument,
  normalizePickedImage,
  type AttachmentSource,
  type DismissWaiter,
  type PickedAsset,
} from './attachmentFlow'
import { composeState, localCompletion } from './composition'
import { PersistentHint, persistentHelp, usePersistentDraft } from './persistent'
import { linkMessage, type PersistentPicker } from './persistentMode'
import {
  hasComposerTokenTrigger,
  mayTriggerComposerSuggestion,
  shouldTrackCaretState,
} from './composerLayout'
import {
  applyComposerToken,
  buildMentionSuggestions,
  buildSlashSuggestions,
  findActiveComposerToken,
  inferExternalAgentId,
  insertTriggerAtCursor,
  isTokenAtMessageStart,
  popoverGroupLabel,
  type ComposerPluginEntry,
  type MentionSuggestion,
  type SlashSuggestion,
} from './composerTokens'
import { check, errorCode, object, rows } from '../core/decode'
import { mobile, type Chat, type Host, type Upload } from '../core'
import { stage } from '../stage'
import {
  cancelDictation,
  dictation,
  observeCompletion,
  observeEscape,
  observeImagePaste,
  observeShortcut,
  type ImagePasteEvent,
} from '../system'
import { AgentBrandIcon, ModelBrandIcon } from './brandIcons'
import {
  canInjectFollowUp,
  formatQuotedMarkdown,
  resolveSendPresentation,
  type ActiveTurnSendMode,
} from './followUpQueue'
import { BotFace } from './home'
import {
  Button,
  DelayedSpinner,
  EASE_OUT,
  IconButton,
  Row,
  Sheet,
  Txt,
  styles,
  touch,
  useKit,
  usePresence,
  usePress,
  useReadingExtraPad,
  useScalePress,
} from './kit'
import { Loading, problem, useAction, useFlow, useLoad } from './flow'
import { composerScopeKey, draftText, registerDraftLoader, useDraft } from './draft'
import {
  beginLocalSend,
  createClientMessageId,
  endLocalSend,
  getLocalOutbox,
  isPausedDraft,
  hasActiveLocalSend,
  localOutboxScope,
  settleLocalSend,
  subscribeLocalOutbox,
} from './optimisticTimeline'

const composerStyles = StyleSheet.create({
  actionTouch: { width: 40, height: 40 },
  actionCircle: { width: 40, height: 40, borderRadius: corners.pill },
  attachBtn: { width: 40, height: 40, borderRadius: corners.pill },
  micBtn: { width: 40, height: 40, borderRadius: corners.pill },
  stopInlineBtn: { width: 42, height: 40, borderRadius: corners.pill },
  trailingRow: { gap: 3, flexShrink: 0 },
  focusRing: {
    borderWidth: 1,
    borderCurve: 'continuous',
  },
  noticePad: {
    paddingHorizontal: 8,
  },
})

export async function encodeLocalPickedAssets(
  picked: readonly PickedAsset[],
  existingEncodedBytes = 0,
): Promise<Upload[]> {
  const cacheUri = Paths.cache.uri
  return encodePickedFiles(
    picked,
    {
      inspect(uri) {
        const file = new File(uri)
        return { exists: file.exists, size: file.size }
      },
      readBase64(uri) {
        return new File(uri).base64()
      },
      cleanupCacheFile(uri) {
        const file = new File(uri)
        if (isCacheUri(file.uri, cacheUri) && file.exists) file.delete()
      },
    },
    { existingEncodedBytes },
  )
}

export async function pickAttachmentFiles(
  source: AttachmentSource,
  existingEncodedBytes = 0,
): Promise<Upload[]> {
  if (source === 'clipboard') {
    const hasImage = await Clipboard.hasImageAsync()
    if (!hasImage) throw new Error('NO_CLIPBOARD_IMAGE')
    const img = await Clipboard.getImageAsync({ format: 'png' })
    if (!img?.data) throw new Error('NO_CLIPBOARD_IMAGE')
    return [clipboardImageToUpload(img.data, { existingEncodedBytes })]
  }
  let picked: PickedAsset[]
  if (source === 'files') {
    const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true })
    if (result.canceled) return []
    picked = result.assets.map((asset, i) => normalizePickedDocument(asset, i))
  } else {
    if (source === 'camera' && !(await Picker.requestCameraPermissionsAsync()).granted)
      throw new Error('PERMISSION')
    const result =
      source === 'camera'
        ? await Picker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.82 })
        : await Picker.launchImageLibraryAsync({
            mediaTypes: ['images'],
            allowsMultipleSelection: true,
            selectionLimit: 8,
            quality: 0.85,
            preferredAssetRepresentationMode:
              Picker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
          })
    if (result.canceled) return []
    picked = result.assets.map((asset, i) => normalizePickedImage(asset, i))
  }
  return encodeLocalPickedAssets(picked, existingEncodedBytes)
}

const AttachmentPreview = memo(function AttachmentPreview({
  file,
  index,
  show,
}: {
  file: Upload
  index: number
  show: (i: number) => void
}) {
  const { c, reduceMotion } = useKit()
  const press = usePress(() => show(index))
  const springPress = useScalePress(reduceMotion, 0.97)
  return (
    <Animated.View style={{ transform: [{ scale: springPress.scale }] }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={file.name}
        {...press}
        onPressIn={() => {
          press.onPressIn?.()
          springPress.onPressIn()
        }}
        onPressOut={springPress.onPressOut}
        style={({ pressed }) => [
          styles.row,
          { minHeight: 36, maxWidth: 176, gap: 7, opacity: pressed ? 0.72 : 1 },
        ]}
      >
        {file.mimeType.startsWith('image/') ? (
          <Image
            source={{ uri: 'data:' + file.mimeType + ';base64,' + file.base64 }}
            style={{ width: 30, height: 30, borderRadius: corners.icon, flexShrink: 0 }}
          />
        ) : (
          <FileText size={16} strokeWidth={1.75} color={c.muted} style={{ flexShrink: 0 }} />
        )}
        <Txt numberOfLines={1} kind="meta" style={{ flexShrink: 1, fontSize: 12.5 }}>
          {file.name}
        </Txt>
      </Pressable>
    </Animated.View>
  )
})

function Skills({
  host,
  onSelect,
}: {
  host: Host
  onSelect: (skill: { id: string; name: string }) => void
}) {
  const { t } = useKit()
  const data = useLoad(() => mobile.skills(host.key), [host.key])
  return (
    <>
      <Loading state={data} />
      {data.data?.map((s) => (
        <Row key={s.id} title={s.name} onPress={() => onSelect(s)} />
      ))}
      {!data.data?.length && !data.busy && !data.failure && (
        <Row title={t('没有可用技能', 'No skills available')} />
      )}
    </>
  )
}

const RoundActionButton = memo(function RoundActionButton({
  role, guide,
  enabled,
  busy,
  label,
  hint,
  onPress,
  onLongPress,
}: {
  guide?: boolean
  role: 'stop' | 'send' | 'queue'
  enabled: boolean
  busy?: boolean
  label: string
  hint?: string
  onPress: () => void
  onLongPress?: () => void
}) {
  const { c, reduceMotion } = useKit()
  const spring = useScalePress(reduceMotion, 0.94, !enabled || busy)
  const isStop = role === 'stop'
  const circleFill = !enabled && !busy ? c.hover : c.accent
  const iconColor = !enabled && !busy ? c.muted : c.onAccent

  return (
    <Animated.View style={{ transform: [{ scale: spring.scale }] }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={hint}
        accessibilityState={{ disabled: !enabled || !!busy, busy: !!busy }}
        disabled={!enabled || !!busy}
        hitSlop={{ top: 4, bottom: 6, left: 4, right: 6 }}
        delayLongPress={320}
        onPressIn={spring.onPressIn}
        onPressOut={spring.onPressOut}
        onPress={() => {
          if (enabled && !busy) onPress()
        }}
        onLongPress={
          onLongPress && enabled && !busy
            ? () => {
                spring.onPressOut()
                onLongPress()
              }
            : undefined
        }
        style={[styles.centered, composerStyles.actionTouch]}
      >
        <View
          style={[
            styles.centered,
            composerStyles.actionCircle,
            { backgroundColor: circleFill },
          ]}
        >
          {busy ? (
            <ActivityIndicator size="small" color={iconColor} />
          ) : isStop ? (
            <Square size={16} strokeWidth={1.8} color={iconColor} />
          ) : role === 'queue' ? (
            guide ? <CornerUpLeft size={20} color={iconColor} /> : <ListPlus size={20} strokeWidth={1.85} color={iconColor} />
          ) : (
            <ArrowUp size={20} strokeWidth={1.85} color={iconColor} />
          )}
        </View>
      </Pressable>
    </Animated.View>
  )
})

export const ComposerPopoverContext = createContext<((node: ReactNode) => void) | null>(null)

export type ComposerProps = {
  host: Host
  botId?: string
  onPersistentChange?: (picker?: PersistentPicker) => void
  id: string
  viewport: number
  recording: boolean
  onRecordingChange: (active: boolean) => void
  onStop?: () => void
  canStop?: boolean
  stopping?: boolean
  approvalActive?: boolean
  dock: boolean
  focusChanged: (active:boolean)=>void
  onOpenInfo?: () => void
  onOpenRuntime?: () => void
  onQueueFollowUp?: (
    item: { text: string; uploads: Upload[]; skillId?: string; skillName?: string; persistent?: boolean },
    mode: ActiveTurnSendMode,
  ) => boolean | 'stale'
  onSent?: () => void
}

function lastPlainUserMessageId(chat?: Chat) {
  if (!chat?.messages.length) return ''
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    if (chat.messages[i]?.role === 'user') return chat.messages[i]!.id
  }
  return ''
}

function sameConversationItems<T extends { conversationId: string }>(
  prev: readonly T[],
  next: readonly T[],
  id: string,
) {
  if (prev === next) return true
  let pi = 0
  let ni = 0
  while (true) {
    while (pi < prev.length && prev[pi]!.conversationId !== id) pi++
    while (ni < next.length && next[ni]!.conversationId !== id) ni++
    if (pi >= prev.length && ni >= next.length) return true
    if (pi >= prev.length || ni >= next.length) return false
    if (prev[pi] !== next[ni]) return false
    pi++
    ni++
  }
}

// Isolate Composer from 25fps assistant streaming text_delta / reasoning_delta / tool_updated
// broadcasts so typing and CJK IME composition never contend with streaming re-renders.
function sameComposerProps(prev: ComposerProps, next: ComposerProps) {
  if (
    prev.id !== next.id ||
    prev.botId !== next.botId ||
    prev.onPersistentChange !== next.onPersistentChange ||
    prev.viewport !== next.viewport ||
    prev.recording !== next.recording ||
    prev.canStop !== next.canStop ||
    prev.stopping !== next.stopping ||
    prev.approvalActive !== next.approvalActive ||
    prev.dock !== next.dock ||
    prev.focusChanged !== next.focusChanged ||
    Boolean(prev.onStop) !== Boolean(next.onStop) ||
    Boolean(prev.onOpenRuntime) !== Boolean(next.onOpenRuntime) ||
    Boolean(prev.onQueueFollowUp) !== Boolean(next.onQueueFollowUp)
  ) {
    return false
  }
  const a = prev.host
  const b = next.host
  if (a === b) return true
  if (
    a.key !== b.key ||
    a.environmentId !== b.environmentId ||
    a.status !== b.status ||
    a.writable !== b.writable ||
    a.full !== b.full ||
    a.canQueue !== b.canQueue ||
    a.capabilities.attachmentUploads !== b.capabilities.attachmentUploads ||
    a.uploads[prev.id] !== b.uploads[next.id] ||
    !sameConversationItems(a.deliveries, b.deliveries, next.id) ||
    !sameConversationItems(a.pending, b.pending, next.id) ||
    a.bots !== b.bots ||
    a.projects !== b.projects ||
    a.threads.length !== b.threads.length
  ) {
    return false
  }
  const ca = a.chats[prev.id]
  const cb = b.chats[next.id]
  if (ca === cb) return true
  return (
    ca?.runId === cb?.runId &&
    ca?.archived === cb?.archived &&
    ca?.projectId === cb?.projectId &&
    ca?.setId === cb?.setId &&
    ca?.cwd === cb?.cwd &&
    ca?.agent === cb?.agent &&
    ca?.agentId === cb?.agentId &&
    ca?.model === cb?.model &&
    ca?.reasoningEffort === cb?.reasoningEffort &&
    ca?.runtimeLocked === cb?.runtimeLocked &&
    ca?.botId === cb?.botId &&
    ca?.plan?.mode === cb?.plan?.mode &&
    ca?.replyModelCount === cb?.replyModelCount &&
    Boolean(ca?.messages.length) === Boolean(cb?.messages.length) &&
    lastPlainUserMessageId(ca) === lastPlainUserMessageId(cb)
  )
}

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

export const Composer = memo(function Composer({
  host: h,
  botId,
  onPersistentChange,
  id,
  viewport,
  recording,
  onRecordingChange: record,
  onStop,
  canStop,
  stopping,
  approvalActive,
  dock,
  focusChanged,
  onOpenInfo,
  onOpenRuntime,
  onQueueFollowUp,
  onSent,
}: ComposerProps) {
  const { c, dark, t, zh, feedback, notice, reduceMotion, settings } = useKit()
  const setOverlayPopover = useContext(ComposerPopoverContext)
  const { text, edit, flush, canFill } = useDraft(h, id)
  const inputRef = useRef<ElementRef<typeof TextInput>>(null)
  const { open, isVisible } = useFlow()
  const { height, width, fontScale } = useWindowDimensions()
  const { run, busy } = useAction()
  const files = useAction()
  const [undo, allowUndo] = useState<{ name: string; before: Upload[]; after: Upload[] | null }>()
  const [menu, setMenu] = useState<'add' | 'skills' | 'sendMode' | number>()
  const choosingFor = useRef<string | undefined>(undefined)
  const [menuDismissing, setMenuDismissing] = useState(false)
  const [hasClipboardImage, setHasClipboardImage] = useState(false)
  const [copiedAttachmentImage, setCopiedAttachmentImage] = useState(false)
  const restoreSheetFocusRef = useRef(true)
  const dismissWaiterRef = useRef<DismissWaiter | null>(null)
  if (!dismissWaiterRef.current) dismissWaiterRef.current = createDismissWaiter()
  const attachSeqRef = useRef(0)
  const picking = useRef(false)
  const show = useCallback((next: 'add' | 'skills' | 'sendMode' | number | undefined) => {
    if (picking.current) return
    restoreSheetFocusRef.current = true
    setMenuDismissing(false)
    setMenu(next)
  }, [])
  const handleSheetDismiss = useCallback(() => {
    dismissWaiterRef.current?.notifyDismissed()
  }, [])
  const [skill, select] = useState<{ id: string; name: string }>()
  const [quotedPassage, setQuotedPassage] = useState('')
  const [error, fail] = useState('')
  const sequence = useRef(0)
  const [loading, load] = useState(false)
  const uploads = h.uploads[id] || []
  const chat = h.chats[id]

  const runtime = {
    agentId: chat?.agentId, botId: botId || chat?.botId, plan: chat?.plan, replyModelCount: chat?.replyModelCount,
  }
  const mode = usePersistentDraft(
    composerScopeKey(h.key, h.environmentId, id), runtime,
    h.writable && h.status === 'online' && !chat?.archived && !chat?.runId, text, edit,
  )
  useLayoutEffect(() => {
    onPersistentChange?.(mode.picker)
    return () => onPersistentChange?.(undefined)
  }, [onPersistentChange, mode.picker])
  const { content: composedPayload, issue } = linkMessage(
    runtime, text, mode.selected, quotedPassage ? formatQuotedMarkdown(quotedPassage) : '',
  )
  const persistent = mode.selected || mode.command

  const {
    offline,
    queued,
    uploads: canUpload,
    eligible,
    hasConflict,
    waiting,
    plain,
  } = composeState(h, id, stage, skill?.id, composedPayload)

  // Decouple visual focus feedback (GPU-composited native driver opacity) and submit shortcut
  // registration from React state so tapping an empty composer triggers ZERO React re-renders
  // on frame 0 of the iOS keyboard animation.
  const focusedRef = useRef(false)
  const [tokenFocusActive, setTokenFocusActive] = useState(false)
  const tokenFocusActiveRef = useRef(tokenFocusActive)
  tokenFocusActiveRef.current = tokenFocusActive
  const [focusVisual] = useState(() => new Animated.Value(0))
  const shortcutUnsubRef = useRef<(() => void) | null>(null)
  const active = useIsFocused()
  const [caret, moveCaret] = useState<number>()
  const caretRef = useRef<number | undefined>(caret)
  const caretStateRef = useRef<number | undefined>(caret)
  caretStateRef.current = caret
  const textRef = useRef(text)
  textRef.current = text
  const [forcedSelection, forceSelection] = useState<{ start: number; end: number }>()
  const forcedSelectionRef = useRef(forcedSelection)
  forcedSelectionRef.current = forcedSelection
  const [dismissedTokenKey, dismissToken] = useState<string>()

  useEffect(() => {
    return () => {
      shortcutUnsubRef.current?.()
      shortcutUnsubRef.current = null
    }
  }, [])

  const animateFocusRing = useCallback(
    (isFocused: boolean) => {
      const target = isFocused ? 1 : 0
      if (reduceMotion) {
        focusVisual.setValue(target)
        return
      }
      Animated.timing(focusVisual, {
        toValue: target,
        duration: isFocused ? 120 : 100,
        easing: EASE_OUT,
        useNativeDriver: true,
        isInteraction: false,
      }).start()
    },
    [focusVisual, reduceMotion],
  )

  // Reset transient quote / skill / menu state when switching threads
  const prevScopeRef = useRef(`${h.key}:${id}`)
  if (prevScopeRef.current !== `${h.key}:${id}`) {
    prevScopeRef.current = `${h.key}:${id}`
    if (quotedPassage) setQuotedPassage('')
    if (skill) select(undefined)
    if (error) fail('')
    if (menu !== undefined) setMenu(undefined)
    if (menuDismissing) setMenuDismissing(false)
    if (loading) load(false)
  }

  // Register live draft loader so timeline Quote / Queue Edit actions populate and focus immediately
  useEffect(() => {
    const scope = composerScopeKey(h.key, h.environmentId, id)
    return registerDraftLoader(scope, {
      canFill,
      replace: (next, shouldFocus = true) => {
        void edit(next, true)
        caretRef.current = next.length
        if (mayTriggerComposerSuggestion(next)) moveCaret(next.length)
        if (shouldFocus) {
          setTimeout(() => inputRef.current?.focus(), 40)
        }
      },
      appendQuote: (passage) => {
        setQuotedPassage(passage)
        setTimeout(() => inputRef.current?.focus(), 40)
      },
      flush,
    })
  }, [h.key, h.environmentId, id, edit, flush, canFill])

  const rawToken =
    tokenFocusActive && active && h.writable && !recording && menu === undefined
      ? findActiveComposerToken(text, caret)
      : null
  const tokenKey = rawToken ? `${rawToken.trigger}:${rawToken.start}` : undefined
  const activeToken = rawToken && tokenKey !== dismissedTokenKey ? rawToken : null
  useEffect(() => {
    if (!rawToken && dismissedTokenKey) dismissToken(undefined)
  }, [rawToken, dismissedTokenKey])
  usePageBack(!!activeToken, () => {
    dismissToken(tokenKey)
    return true
  })
  useEffect(() => {
    if (!active || !activeToken) return
    return observeEscape(() => dismissToken(tokenKey))
  }, [active, activeToken, tokenKey])

  const agentId = chat?.agentId || inferExternalAgentId(chat?.agent, chat?.model)
  const canDock = stage >= 2 && h.status === 'online'
  const canTerminal = stage >= 3 && h.status === 'online' && h.full && h.writable
  const slashOpen = !!activeToken && (activeToken.trigger === '/' || activeToken.trigger === '$')
  const mentionOpen = !!activeToken && activeToken.trigger === '@'

  const [skillCatalog, setSkillCatalog] = useState<
    { id: string; name: string; description?: string; argumentHint?: string }[]
  >([])
  const [cliCatalog, setCliCatalog] = useState<
    { name: string; slash: string; description?: string; argumentHint?: string; isSkill?: boolean }[]
  >([])
  const [slashLoading, setSlashLoading] = useState(false)

  useEffect(() => {
    if (!slashOpen || h.status !== 'online') return
    let cancelled = false
    setSlashLoading(true)
    const loadSkills = mobile.skills(h.key, chat?.cwd).catch(() => [])
    const loadCli =
      agentId && mobile.slashCommands
        ? mobile.slashCommands(h.key, agentId, id, chat?.projectId).catch(() => [])
        : Promise.resolve([])
    void Promise.all([loadSkills, loadCli]).then(([sk, cli]) => {
      if (cancelled) return
      setSkillCatalog(sk)
      setCliCatalog(cli)
      setSlashLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [slashOpen, h.key, h.status, chat?.cwd, chat?.projectId, id, agentId])

  const [pluginCatalog, setPluginCatalog] = useState<ComposerPluginEntry[]>([])
  const [fileResults, setFileResults] = useState<{ path: string; dir: boolean }[]>([])
  const [fileLoading, setFileLoading] = useState(false)
  const resolvedWorkdir = useRef<{ scope: string; cwd: string | null }>({ scope: '', cwd: null })

  useEffect(() => {
    if (!mentionOpen || h.status !== 'online') return
    let cancelled = false
    if (mobile.composerPlugins) {
      void mobile
        .composerPlugins(h.key, agentId, id, chat?.projectId)
        .then((items) => {
          if (!cancelled) setPluginCatalog(items)
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
    }
  }, [mentionOpen, h.key, h.status, agentId, id, chat?.projectId])

  const fileQuery = mentionOpen ? activeToken.query : null
  useEffect(() => {
    if (fileQuery === null || !canDock) {
      setFileResults([])
      setFileLoading(false)
      return
    }
    let cancelled = false
    setFileLoading(true)
    const scope = `${h.key}:${id}:${chat?.cwd ?? ''}`
    const timer = setTimeout(
      () => {
        void (async () => {
          try {
            let cwd = resolvedWorkdir.current.scope === scope ? resolvedWorkdir.current.cwd : null
            if (!cwd) {
              const rawCwd = await mobile.development(h.key, 'dock_resolve_cwd', { conversationId: id })
              cwd = typeof rawCwd === 'string' && rawCwd.trim() ? rawCwd : null
              resolvedWorkdir.current = { scope, cwd }
            }
            if (cancelled) return
            if (!cwd) {
              setFileResults([])
              setFileLoading(false)
              return
            }
            const q = fileQuery.trim()
            const resp = object(
              await mobile.development(
                h.key,
                q ? 'dock_fs_search' : 'dock_fs_list',
                q
                  ? { workdir: cwd, conversationId: id, query: q, maxResults: 32 }
                  : { workdir: cwd, conversationId: id, path: '', maxResults: 40 },
              ),
            )
            if (cancelled) return
            const entries = rows(resp.entries).flatMap((r) => {
              if (typeof r.path !== 'string' || (r.kind !== 'file' && r.kind !== 'dir')) return []
              check(r.path.length > 0)
              return [{ path: r.path, dir: r.kind === 'dir' }]
            })
            if (!q) entries.sort((a, b) => Number(a.dir) - Number(b.dir))
            setFileResults(entries.slice(0, 20))
          } catch {
            if (!cancelled) setFileResults([])
          } finally {
            if (!cancelled) setFileLoading(false)
          }
        })()
      },
      fileQuery.trim() ? 140 : 0,
    )
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [fileQuery, canDock, h.key, id, chat?.cwd])

  const slashItems =
    slashOpen && activeToken
      ? buildSlashSuggestions({
          trigger: activeToken.trigger === '$' ? '$' : '/',
          query: activeToken.query,
          atMessageStart: isTokenAtMessageStart(text, activeToken),
          persistent: runtime.agentId === 'builtin' && !runtime.botId,
          zh,
          canDock,
          canTerminal,
          canUpload,
          canUsage: h.full,
          hasMessages: (chat?.messages.length ?? 0) > 0,
          skills: skillCatalog,
          externalCommands: cliCatalog,
        })
      : []

  const mentionItems =
    mentionOpen && activeToken
      ? buildMentionSuggestions({
          query: activeToken.query,
          zh,
          bots: h.bots,
          currentBotId: chat?.botId,
          threads: h.threads,
          currentThreadId: id,
          projects: h.projects,
          plugins: pluginCatalog,
          files: fileResults,
        })
      : []

  const popoverVisible = slashOpen || mentionOpen
  const popoverPresence = usePresence(popoverVisible, reduceMotion, {
    enterDuration: 165,
    exitDuration: 120,
  })

  const applyEditWithCursor = (nextText: string, nextCursor: number) => {
    void edit(nextText, true)
    caretRef.current = nextCursor
    moveCaret(nextCursor)
    forceSelection({ start: nextCursor, end: nextCursor })
  }

  const pickSlashItem = (item: SlashSuggestion) => {
    if (!activeToken) return
    feedback('select')
    if (item.kind === 'action' && item.actionId) {
      const next = applyComposerToken(text, activeToken, '')
      applyEditWithCursor(next.text, next.cursor)
      Keyboard.dismiss()
      if (item.actionId === 'attach') {
        show('add')
      } else if (item.actionId === 'new' || item.actionId === 'clear') {
        open({ name: 'new', hostId: h.key, projectId: chat?.projectId, setId: chat?.setId })
      } else if (item.actionId === 'model') {
        ;(onOpenRuntime ?? onOpenInfo)?.()
      } else if (item.actionId === 'usage') {
        open({ name: 'usage' })
      } else {
        open({ name: 'tools', hostId: h.key, id, initial: item.actionId })
      }
      return
    }
    const next = applyComposerToken(text, activeToken, item.slash)
    applyEditWithCursor(next.text, next.cursor)
    inputRef.current?.focus()
  }

  const pickMentionItem = (item: MentionSuggestion) => {
    if (!activeToken) return
    feedback('select')
    const next = applyComposerToken(text, activeToken, item.insert)
    applyEditWithCursor(next.text, next.cursor)
    inputRef.current?.focus()
  }

  const triggerQuickInsert = (ch: '/' | '@') => {
    feedback('select')
    dismissToken(undefined)
    const next = insertTriggerAtCursor(text, ch, caretRef.current)
    applyEditWithCursor(next.text, next.cursor)
    focusedRef.current = true
    setTokenFocusActive(true)
    animateFocusRing(true)
    inputRef.current?.focus()
  }

  const editingFiles = loading || menuDismissing || files.busy
  const hasContent = !!composedPayload.trim() || uploads.length > 0
  const running = Boolean(chat?.runId)
  const outboxKey = localOutboxScope(h.key, h.environmentId, id)
  const changingModel = useSyncExternalStore(subscribeOptimisticRuntime, () => isSwitchingRuntime(outboxKey))
  const localSends = useSyncExternalStore(
    subscribeLocalOutbox,
    useCallback(() => getLocalOutbox(outboxKey), [outboxKey]),
  )
  const hasInFlightSend =
    hasActiveLocalSend(localSends) ||
    h.deliveries.some(
      (d) =>
        d.conversationId === id &&
        d.command === 'chat_send_message' &&
        (d.state === 'sending' || d.state === 'unknown'),
    )
  const pausedItems = useMemo(
    () => h.deliveries.filter((d) => d.conversationId === id && isPausedDraft(d)),
    [h.deliveries, id],
  )
  const paused = pausedItems[0]
  const recover = (restore: boolean) => {
    if (!paused) return
    feedback('select')
    void run(async () => {
      if (restore) {
        const current = await flush()
        if (draftText(h, id) !== current) throw new Error('STORAGE')
      }
      // Keep the journal authoritative. Do not resubmit a remote command or
      // replace more recent keystrokes in another conversation after navigation.
      await mobile.cancel(h.key, paused.id, restore)
      if (restore && mounted.current && isVisible() && scopeRef.current === `${h.key}:${id}`)
        inputRef.current?.focus()
    })
  }
  const hasBlockingFailure = h.deliveries.some(
    (d) => d.conversationId === id && (d.state === 'paused' || d.state === 'rejected'),
  )
  const turnBusy = running || hasInFlightSend
  const canGuide = Boolean(
    running && !stopping && mobile.steer && canInjectFollowUp(chat?.agentId, { uploads, skillId: skill?.id, persistent }),
  )
  const guideDefault = canGuide && settings.followUp === 'guide'
  const showOfflineNotice = useDelayedFlag(offline, 2200)
  const canQueueWhileRunning =
    Boolean(onQueueFollowUp) &&
    h.writable &&
    h.status === 'online' &&
    !chat?.archived &&
    !hasBlockingFailure &&
    !waiting

  const presentation = resolveSendPresentation({
    running: turnBusy,
    canStop: Boolean(running && onStop && canStop && !stopping),
    canQueueWhileRunning,
    hasContent,
    eligibleWhenIdle: eligible && !changingModel,
    busy,
    recording,
    editingFiles,
  })
  const showSendModes = presentation.role === 'queue' && presentation.enabled &&
    (canGuide || presentation.canInterruptAndSend)

  const tight = viewport < 4 * touch
  const extraPad = useReadingExtraPad()
  const suggest =
    tokenFocusActive &&
    active &&
    !tight &&
    !popoverVisible &&
    caret === text.length &&
    plain &&
    !busy &&
    !recording &&
    !editingFiles &&
    !waiting &&
    !skill &&
    !quotedPassage &&
    !uploads.length &&
    menu === undefined
  const completion = suggest ? localCompletion(text, chat?.messages) : undefined
  const accept = useCallback(() => {
    if (!completion) return
    void edit(completion, true)
    feedback('select')
  }, [completion, edit, feedback])
  const completePress = usePress(accept)
  const completeSpring = useScalePress(reduceMotion, 0.98)
  useEffect(() => {
    if (completion) return observeCompletion(accept)
  }, [completion, accept])

  const canUndo = !!undo && !hasConflict && (h.uploads[id] ?? null) === undo.after
  useEffect(() => {
    if (!undo) return
    if (!active || !canUndo) {
      allowUndo(undefined)
      return
    }
    const timer = setTimeout(() => allowUndo(undefined), 8000)
    return () => clearTimeout(timer)
  }, [undo, active, canUndo])

  const [uploaded, progress] = useState(0)
  const [uploadingTotal, setUploadingTotal] = useState(0)
  const listening = useRef(false)
  const mounted = useRef(true)
  const scopeRef = useRef(`${h.key}:${id}`)
  scopeRef.current = `${h.key}:${id}`
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    return () => {
      ++attachSeqRef.current
      picking.current = false
      dismissWaiterRef.current?.cancel()
    }
  }, [h.key, id])
  useFocusEffect(
    useCallback(() => {
      return () => {
        if (!listening.current) return
        ++sequence.current
        listening.current = false
        record(false)
        void cancelDictation().catch(() => {})
      }
    }, [record]),
  )

  const compact = width < 360 || fontScale > 1.2

  function remove(index: number) {
    if (busy || editingFiles || !uploads[index]) return
    const next = uploads.filter((_, i) => i !== index)
    files.run(async () => {
      await mobile.draftUploads(h.key, id, next, uploads)
      allowUndo({ name: uploads[index].name, before: uploads, after: next.length ? next : null })
    }, fail)
  }

  function restore() {
    if (!undo || !canUndo || busy || editingFiles) return
    files.run(async () => {
      const current = routesOf(mobile.snapshot()).find((x) => x.key === h.key)
      if (!current || composeState(current, id, stage).hasConflict) throw new Error('STALE')
      await mobile.draftUploads(h.key, id, undo.before, undo.after)
      allowUndo(undefined)
      feedback('select')
    }, fail)
  }

  function cancelAttach() {
    ++attachSeqRef.current
    picking.current = false
    load(false)
    setMenuDismissing(false)
    dismissWaiterRef.current?.cancel()
    fail('')
  }

  async function attach(source: AttachmentSource) {
    if (picking.current || !canUpload || files.busy || busy) return
    const scope = `${h.key}:${id}`
    const op = ++attachSeqRef.current
    const sheetWasOpen = menu !== undefined
    picking.current = true
    fail('')
    try {
      if (sheetWasOpen) {
        // On iOS UIKit, presenting a native picker while `<Modal>` is still visible or
        // mid-dismissal silently drops presentation and leaves Expo's Promise hanging.
        restoreSheetFocusRef.current = false
        await dismissWaiterRef.current!.wait({
          isOpen: true,
          platform: Platform.OS,
          beginHide: () => setMenuDismissing(true),
          onSettled: () => {
            if (!mounted.current) return
            setMenuDismissing(false)
            setMenu(undefined)
          },
        })
        if (!mounted.current || scopeRef.current !== scope || attachSeqRef.current !== op) return
      }
      load(true)
      const latestBefore = routesOf(mobile.snapshot()).find((x) => x.key === h.key)
      const currentUploads = latestBefore?.uploads[id] ?? uploads
      const added = await pickAttachmentFiles(source, encodedUploadsBytes(currentUploads))
      if (!mounted.current || scopeRef.current !== scope || attachSeqRef.current !== op || !added.length) return
      const latestAfter = routesOf(mobile.snapshot()).find((x) => x.key === h.key)
      const baseUploads = latestAfter?.uploads[id] ?? currentUploads
      const expectedUploads = latestAfter ? (latestAfter.uploads[id] ?? null) : (h.uploads[id] ?? null)
      const all = [...baseUploads, ...added]
      if (encodedUploadsBytes(all) > ATTACHMENT_ENCODED_CAP) throw new Error('SIZE')
      await mobile.draftUploads(h.key, id, all, expectedUploads)
      if (source === 'clipboard') feedback('confirm')
    } catch (e) {
      if (!mounted.current || scopeRef.current !== scope || attachSeqRef.current !== op) return
      fail(formatAttachmentError(e, source, t, problem))
    } finally {
      if (attachSeqRef.current === op) {
        picking.current = false
        if (mounted.current) load(false)
      }
    }
  }

  const handleNativeImagePaste = useCallback(
    async (event: ImagePasteEvent) => {
      if (picking.current || files.busy || busy) return
      if (!canUpload) {
        fail(t('当前电脑不支持附件，请更新电脑端。', 'Update the computer to send attachments.'))
        return
      }
      const scope = `${h.key}:${id}`
      const op = ++attachSeqRef.current
      picking.current = true
      fail('')
      load(true)
      try {
        if (event.error) throw new Error(event.error)
        const incoming = event.files ?? []
        if (!incoming.length) return
        const latestBefore = routesOf(mobile.snapshot()).find((x) => x.key === h.key)
        const currentUploads = latestBefore?.uploads[id] ?? uploads
        const added = await encodeLocalPickedAssets(incoming, encodedUploadsBytes(currentUploads))
        if (!mounted.current || scopeRef.current !== scope || attachSeqRef.current !== op || !added.length) return
        const latestAfter = routesOf(mobile.snapshot()).find((x) => x.key === h.key)
        const baseUploads = latestAfter?.uploads[id] ?? currentUploads
        const expectedUploads = latestAfter ? (latestAfter.uploads[id] ?? null) : (h.uploads[id] ?? null)
        const all = [...baseUploads, ...added]
        if (encodedUploadsBytes(all) > ATTACHMENT_ENCODED_CAP) throw new Error('SIZE')
        await mobile.draftUploads(h.key, id, all, expectedUploads)
        feedback('confirm')
      } catch (e) {
        if (!mounted.current || scopeRef.current !== scope || attachSeqRef.current !== op) return
        fail(formatAttachmentError(e, 'clipboard', t, problem))
      } finally {
        if (attachSeqRef.current === op) {
          picking.current = false
          if (mounted.current) load(false)
        }
      }
    },
    [busy, canUpload, feedback, files.busy, h.key, h.uploads, id, t, uploads],
  )
  const handleNativeImagePasteRef = useRef(handleNativeImagePaste)
  handleNativeImagePasteRef.current = handleNativeImagePaste

  useEffect(() => {
    if (!active) return
    return observeImagePaste((event) => {
      void handleNativeImagePasteRef.current(event)
    })
  }, [active])

  useEffect(() => {
    if (menu !== 'add' || !canUpload) {
      setHasClipboardImage(false)
      return
    }
    let cancelled = false
    void Clipboard.hasImageAsync()
      .then((has) => {
        if (!cancelled) setHasClipboardImage(has)
      })
      .catch(() => {
        if (!cancelled) setHasClipboardImage(false)
      })
    return () => {
      cancelled = true
    }
  }, [menu, canUpload])

  useEffect(() => {
    if (!copiedAttachmentImage) return
    const timer = setTimeout(() => setCopiedAttachmentImage(false), 1500)
    return () => clearTimeout(timer)
  }, [copiedAttachmentImage])

  async function speak() {
    const turn = ++sequence.current
    if (listening.current) {
      listening.current = false
      record(false)
      await cancelDictation().catch(() => {})
      return
    }
    listening.current = true
    record(true)
    fail('')
    try {
      const speech = await dictation()
      if (sequence.current !== turn || !speech.trim()) return
      const latestText = await flush()
      await edit([latestText, speech].filter(Boolean).join(' '), true)
    } catch {
      if (sequence.current === turn)
        fail(
          t(
            '无法使用本地语音识别，请检查权限和离线语音包，或继续打字。',
            'On-device dictation unavailable. Check permissions and offline language support, or type.',
          ),
        )
    } finally {
      if (sequence.current === turn) {
        listening.current = false
        record(false)
      }
    }
  }

  function checkDraft() {
    if (!issue) return true
    show(undefined)
    if (issue === 'alias') {
      mode.expandAlias()
      fail('')
    } else {
      fail(persistentHelp(issue, t))
    }
    return false
  }

  function submitFollowUp(sendMode: ActiveTurnSendMode) {
    if (!onQueueFollowUp || !hasContent || busy || editingFiles || recording) return
    if (
      presentation.role !== 'queue' || !presentation.enabled ||
      (menu === 'sendMode' && choosingFor.current !== chat?.runId) ||
      (sendMode === 'steer' && !canGuide) ||
      (sendMode === 'interrupt' && !presentation.canInterruptAndSend)
    ) {
      show(undefined)
      fail(t('当前任务已变更，输入已保留。', 'The active turn changed. Your draft was kept.'))
      return
    }
    if (!checkDraft()) return
    const payload = composedPayload
    const queuedUploads = uploads.slice()
    const activeSkill = skill
    const result = onQueueFollowUp(
      { text: payload, uploads: queuedUploads, skillId: activeSkill?.id, skillName: activeSkill?.name, persistent },
      sendMode,
    )
    if (result !== true) {
      show(undefined)
      fail(result === 'stale'
        ? t('当前任务已变更，输入已保留。', 'The active turn changed. Your draft was kept.')
        : t('队列已满，请先处理待发消息。', 'Queue full. Review queued messages first.'))
      return
    }
    fail('')
    allowUndo(undefined)
    feedback('confirm')
    show(undefined)
    mode.onSent()
    void edit('', true)
    if (queuedUploads.length) {
      void mobile.draftUploads(h.key, id, [], h.uploads[id] ?? null).catch(() => {})
    }
    setQuotedPassage('')
    select(undefined)
    if (sendMode === 'interrupt') onSent?.()
  }

  function send(followUpMode?: ActiveTurnSendMode) {
    if (busy || editingFiles || recording || isSwitchingRuntime(outboxKey)) return
    if (presentation.role === 'stop') {
      if (!canStop || stopping) return
      feedback('select')
      onStop?.()
      return
    }
    if (presentation.role === 'queue') {
      if (!presentation.enabled) return
      submitFollowUp(followUpMode ?? (guideDefault ? 'steer' : 'queue'))
      return
    }
    if (!presentation.enabled || !hasContent || !checkDraft()) return
    if (picking.current || listening.current) {
      fail(problem('STALE', t))
      return
    }
    const payload = composedPayload
    const current = routesOf(mobile.snapshot()).find((x) => x.key === h.key)
    if (
      !current ||
      current.status !== h.status ||
      current.chats[id]?.agentId !== chat?.agentId ||
      (persistent && !!linkMessage(current.chats[id] ?? {}, text, mode.selected).issue) ||
      current.uploads[id] !== h.uploads[id] ||
      !composeState(current, id, stage, skill?.id, payload).eligible
    ) {
      fail(problem('STALE', t))
      return
    }

    const msgId = createClientMessageId()
    const targetScope = `${h.key}:${id}`
    const targetOutboxKey = outboxKey
    const sentUploads = uploads.slice()
    const sentSkillId = skill?.id
    const sentRawText = mode.selected ? linkMessage(runtime, text, true).content : text
    const sentQuote = quotedPassage
    const afterMessageId = current.chats[id]?.messages.at(-1)?.id

    fail('')
    allowUndo(undefined)
    beginLocalSend(targetOutboxKey, {
      messageId: msgId,
      text: payload,
      uploads: sentUploads,
      createdAt: Date.now(),
      afterMessageId,
    })
    mode.onSent()
    void edit('', true)
    if (sentQuote) setQuotedPassage('')
    if (skill) select(undefined)
    if (sentUploads.length) {
      progress(0)
      setUploadingTotal(sentUploads.length)
      void mobile.draftUploads(h.key, id, [], h.uploads[id] ?? null).catch(() => {})
    }
    feedback('select')
    onSent?.()

    void (async () => {
      let discardImmediate = false
      try {
        await mobile.send(
          h.key,
          id,
          payload,
          sentUploads,
          sentSkillId,
          sentUploads.length > 0
            ? (count) => {
                if (!mounted.current || scopeRef.current !== targetScope) return
                progress(count)
                if (count >= sentUploads.length) setUploadingTotal(0)
              }
            : undefined,
          msgId,
        )
        if (!offline && isVisible()) feedback('confirm')
      } catch (err) {
        const code = errorCode(err) || (err instanceof Error ? err.message : '')
        // Long-running turns (>30s) hit the native HTTP timeout and transition to `unknown`
        // while WebSocket continues streaming and Session auto-reconciles on completion.
        if (code === 'UNKNOWN') return
        const latestHost = routesOf(mobile.snapshot()).find((x) => x.key === h.key)
        const recorded =
          latestHost?.deliveries.some((d) => d.messageId === msgId) ||
          latestHost?.chats[id]?.messages.some((m) => m.id === msgId)
        if (!recorded) {
          discardImmediate = true
          if (mounted.current && scopeRef.current === targetScope) {
            fail(problem(err, t))
            if (!draftText(latestHost ?? h, id).trim()) {
              void edit(sentRawText, true)
              if (sentQuote) setQuotedPassage(sentQuote)
            }
            if (sentUploads.length && !latestHost?.uploads[id]?.length) {
              void mobile.draftUploads(h.key, id, sentUploads, latestHost?.uploads[id] ?? null).catch(() => {})
            }
          }
        }
      } finally {
        if (mounted.current && scopeRef.current === targetScope) {
          setUploadingTotal(0)
        }
        if (discardImmediate) endLocalSend(targetOutboxKey, msgId)
        else settleLocalSend(targetOutboxKey, msgId)
      }
    })()
  }

  const sendRef = useRef(send)
  sendRef.current = send

  const handleSendPress = useCallback(() => sendRef.current(), [])
  const handleSendLongPress = useCallback(() => {
    if (picking.current) return
    choosingFor.current = chat?.runId
    feedback('confirm')
    Keyboard.dismiss()
    show('sendMode')
  }, [feedback, show, chat?.runId])

  const handleInputFocus = useCallback(() => {
    focusedRef.current = true
    focusChanged(true)
    animateFocusRing(true)
    if (!shortcutUnsubRef.current) {
      shortcutUnsubRef.current = observeShortcut('submit', () => sendRef.current())
    }
    if (mayTriggerComposerSuggestion(textRef.current)) {
      startTransition(() => {
        if (!focusedRef.current) return
        if (!tokenFocusActiveRef.current) setTokenFocusActive(true)
        const cPos = caretRef.current ?? textRef.current.length
        if (caretStateRef.current !== cPos) moveCaret(cPos)
      })
    }
  }, [animateFocusRing, focusChanged])

  const handleInputBlur = useCallback(() => {
    focusedRef.current = false
    focusChanged(false)
    animateFocusRing(false)
    shortcutUnsubRef.current?.()
    shortcutUnsubRef.current = null
    if (forcedSelectionRef.current !== undefined) forceSelection(undefined)
    if (tokenFocusActiveRef.current) setTokenFocusActive(false)
    void flush()
  }, [animateFocusRing, flush, focusChanged])

  const file = typeof menu === 'number' ? uploads[menu] : undefined
  const slotRole = presentation.role
  const [slotPop] = useState(() => new Animated.Value(1))
  const prevSlotRole = useRef(slotRole)
  useEffect(() => {
    if (prevSlotRole.current !== slotRole && !reduceMotion) {
      slotPop.setValue(0.93)
      Animated.timing(slotPop, {
        toValue: 1,
        duration: 140,
        easing: EASE_OUT,
        useNativeDriver: true,
        isInteraction: false,
      }).start()
    }
    prevSlotRole.current = slotRole
  }, [slotRole, reduceMotion, slotPop])

  const popoverMaxH = Math.min(184, Math.max(84, Math.round((viewport || 320) - 110)))
  const groupTitle = activeToken ? popoverGroupLabel(activeToken.trigger, mentionItems, zh) : ''
  const popoverSnapRef = useRef<{
    slashOpen: boolean
    trigger: '/' | '$' | '@'
    groupTitle: string
    slashItems: SlashSuggestion[]
    mentionItems: MentionSuggestion[]
    slashLoading: boolean
    fileLoading: boolean
  } | null>(null)
  if (popoverVisible && activeToken) {
    popoverSnapRef.current = {
      slashOpen,
      trigger: activeToken.trigger,
      groupTitle,
      slashItems,
      mentionItems,
      slashLoading,
      fileLoading,
    }
  }
  const snap = popoverSnapRef.current
  const popoverCard =
    popoverPresence.mounted && snap ? (
      <Animated.View
        pointerEvents={popoverVisible ? 'auto' : 'none'}
        style={{
          borderRadius: corners.field,
          borderCurve: 'continuous',
          backgroundColor: c.elevated,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: c.border,
          boxShadow: `0 12px 28px -10px ${c.shadowStrong}, 0 2px 6px ${c.shadow}`,
          overflow: 'hidden',
          transformOrigin: '50% 100%',
          opacity: popoverPresence.progress,
          transform: [
            {
              translateY: popoverPresence.progress.interpolate({
                inputRange: [0, 1],
                outputRange: [6, 0],
              }),
            },
            {
              scale: popoverPresence.progress.interpolate({
                inputRange: [0, 1],
                outputRange: [0.97, 1],
              }),
            },
          ],
        }}
      >
        <View style={[styles.row, { paddingHorizontal: 14, paddingTop: 9, paddingBottom: 3 }]}>
          <Txt
            kind="meta"
            style={{
              flex: 1,
              fontSize: 10.5,
              lineHeight: 14,
              fontWeight: '700',
              letterSpacing: 0.7,
              color: c.muted,
            }}
          >
            {snap.groupTitle}
          </Txt>
          {(snap.slashLoading || snap.fileLoading) && <DelayedSpinner size="small" color={c.accent} />}
        </View>
        {snap.slashOpen ? (
          snap.slashItems.length > 0 ? (
            <ScrollView
              style={{ maxHeight: popoverMaxH }}
              contentContainerStyle={{ padding: 4, gap: 1 }}
              keyboardShouldPersistTaps="always"
              showsVerticalScrollIndicator={false}
              directionalLockEnabled
              overScrollMode="never"
            >
              {snap.slashItems.map((item) => {
                return (
                  <Pressable
                    key={item.id}
                    accessibilityRole="button"
                    accessibilityLabel={`${item.title} ${item.description}`}
                    onPress={() => pickSlashItem(item)}
                    style={({ pressed }) => [
                      styles.row,
                      {
                        gap: 9,
                        paddingHorizontal: 10,
                        paddingVertical: 9,
                        borderRadius: corners.inset,
                        borderCurve: 'continuous',
                        backgroundColor: pressed ? c.hover : 'transparent',
                      },
                    ]}
                  >
                    {item.kind === 'skill' ? (
                      <Stars size={14} strokeWidth={1.8} color={c.accent} />
                    ) : (
                      <Terminal size={14} strokeWidth={1.8} color={c.secondary} />
                    )}
                    <Txt
                      numberOfLines={1}
                      style={{
                        flexShrink: 0,
                        maxWidth: '56%',
                        fontSize: 14.5,
                        lineHeight: 20,
                        fontWeight: '500',
                        color: c.text,
                      }}
                    >
                      {item.isSlashSkill ? (
                        <>
                          <Txt style={{ fontSize: 14.5, lineHeight: 20, color: c.muted }}>skill:</Txt>
                          {item.label}
                        </>
                      ) : (
                        item.title
                      )}
                    </Txt>
                    {!!item.description && (
                      <Txt
                        kind="meta"
                        numberOfLines={1}
                        style={{ flex: 1, minWidth: 0, fontSize: 12, color: c.muted }}
                      >
                        {item.description}
                      </Txt>
                    )}
                  </Pressable>
                )
              })}
            </ScrollView>
          ) : (
            <View style={{ paddingHorizontal: 14, paddingVertical: 10 }}>
              <Txt kind="meta" style={{ fontSize: 12, color: c.muted }}>
                {snap.slashLoading
                  ? t('正在加载…', 'Loading…')
                  : snap.trigger === '$'
                    ? t('未找到匹配的技能。', 'No skills found.')
                    : t('没有匹配的命令。', 'No matching commands.')}
              </Txt>
            </View>
          )
        ) : snap.mentionItems.length > 0 ? (
          <ScrollView
            style={{ maxHeight: popoverMaxH }}
            contentContainerStyle={{ padding: 4, gap: 1 }}
            keyboardShouldPersistTaps="always"
            showsVerticalScrollIndicator={false}
            directionalLockEnabled
            overScrollMode="never"
          >
            {snap.mentionItems.map((item) => {
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityLabel={`${item.label} ${item.subtitle}`}
                  onPress={() => pickMentionItem(item)}
                  style={({ pressed }) => [
                    styles.row,
                    {
                      gap: 9,
                      paddingHorizontal: 10,
                      paddingVertical: 9,
                      borderRadius: corners.inset,
                      borderCurve: 'continuous',
                      backgroundColor: pressed ? c.hover : 'transparent',
                    },
                  ]}
                >
                  {item.kind === 'bot' ? (
                    <BotFace bot={item.bot} size={20} />
                  ) : item.kind === 'plugin' ? (
                    <Blocks size={15} strokeWidth={1.8} color={c.accent} />
                  ) : item.kind === 'thread' ? (
                    <MessageSquare size={14} strokeWidth={1.8} color={c.secondary} />
                  ) : item.kind === 'project' ? (
                    <FolderGit2 size={15} strokeWidth={1.8} color={c.secondary} />
                  ) : item.dir ? (
                    <Folder size={15} strokeWidth={1.8} color={c.secondary} />
                  ) : (
                    <FileCode size={15} strokeWidth={1.8} color={c.secondary} />
                  )}
                  <Txt
                    numberOfLines={1}
                    style={{
                      flexShrink: 0,
                      maxWidth: item.kind === 'thread' ? '48%' : '62%',
                      fontSize: 14.5,
                      lineHeight: 20,
                      fontWeight: '500',
                      color: c.text,
                    }}
                  >
                    {item.label}
                  </Txt>
                  {!!item.subtitle && (
                    <Txt
                      kind="meta"
                      numberOfLines={1}
                      ellipsizeMode={item.kind === 'file' ? 'middle' : 'tail'}
                      style={{ flex: 1, minWidth: 0, fontSize: 12, color: c.muted }}
                    >
                      {item.subtitle}
                    </Txt>
                  )}
                </Pressable>
              )
            })}
          </ScrollView>
        ) : (
          <View style={{ paddingHorizontal: 14, paddingVertical: 10 }}>
            <Txt kind="meta" style={{ fontSize: 12, color: c.muted }}>
              {snap.fileLoading
                ? t('正在搜索文件…', 'Searching files…')
                : t('没有匹配的引用。', 'No matching mentions.')}
            </Txt>
          </View>
        )}
      </Animated.View>
    ) : null

  const lastOverlayActiveRef = useRef(false)
  useEffect(() => {
    if (!setOverlayPopover) return
    if (popoverCard) {
      lastOverlayActiveRef.current = true
      setOverlayPopover(popoverCard)
    } else if (lastOverlayActiveRef.current) {
      lastOverlayActiveRef.current = false
      setOverlayPopover(null)
    }
  }, [setOverlayPopover, popoverCard])

  useEffect(() => {
    if (!setOverlayPopover) return
    return () => {
      if (lastOverlayActiveRef.current) {
        lastOverlayActiveRef.current = false
        setOverlayPopover(null)
      }
    }
  }, [setOverlayPopover])

  const attachBtn = stage >= 2 && (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('附件和技能', 'Attachments and skills')}
      disabled={busy || editingFiles}
      hitSlop={{ top: 4, bottom: 6, left: 6, right: 4 }}
      onPress={() => {
        feedback('select')
        Keyboard.dismiss()
        show('add')
      }}
      style={({ pressed }) => [
        styles.centered,
        composerStyles.attachBtn,
        {
          backgroundColor: pressed ? c.hover : 'transparent',
          opacity: busy || editingFiles ? 0.45 : 1,
        },
      ]}
    >
      <Plus size={21} strokeWidth={1.85} color={c.secondary} />
    </Pressable>
  )

  const showVoice = stage >= 2 && (recording || (!turnBusy && !hasContent && !busy))
  const trailingButtons = (
    <View style={[styles.row, composerStyles.trailingRow]}>
      {showVoice && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            recording ? t('取消听写', 'Cancel dictation') : t('本机听写', 'On-device dictation')
          }
          hitSlop={{ top: 4, bottom: 6, left: 4, right: 2 }}
          onPress={speak}
          style={({ pressed }) => [
            styles.centered,
            composerStyles.micBtn,
            {
              backgroundColor: pressed ? c.hover : 'transparent',
            },
          ]}
        >
          {recording ? (
            <Square size={14} strokeWidth={2.2} color={c.danger} fill={c.danger} />
          ) : (
            <Mic size={20} strokeWidth={1.85} color={c.text} />
          )}
        </Pressable>
      )}
      {!showVoice && showSendModes && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('选择发送方式', 'Choose how to send')}
          onPress={handleSendLongPress}
          style={({ pressed }) => [
            styles.row,
            { minHeight: 40, minWidth: 32, justifyContent: 'center', gap: 2, paddingHorizontal: 4, opacity: pressed ? 0.55 : 1 },
          ]}
        >
          {(!dock || !compact) && (
            <Txt numberOfLines={1} maxFontSizeMultiplier={1.15} kind="meta" style={{ color: c.accent, fontWeight: '600' }}>
              {guideDefault ? t('引导', 'Guide') : t('排队', 'Queue')}
            </Txt>
          )}
          <ChevronDown size={14} color={c.accent} />
        </Pressable>
      )}
      {!showVoice && running && hasContent && !!onStop && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={stopping ? t('正在请求停止', 'Stopping') : t('停止当前运行', 'Stop current run')}
          disabled={!canStop || !!stopping}
          hitSlop={{ top: 4, bottom: 6, left: 2, right: 2 }}
          onPress={() => {
            feedback('select')
            onStop()
          }}
          style={({ pressed }) => [
            styles.centered,
            composerStyles.stopInlineBtn,
            {
              backgroundColor: pressed ? c.dangerSoft : 'transparent',
              opacity: !canStop || stopping ? 0.45 : 1,
            },
          ]}
        >
          {stopping ? (
            <ActivityIndicator size="small" color={c.danger} />
          ) : (
            <CircleStop size={21} strokeWidth={1.8} color={c.text} />
          )}
        </Pressable>
      )}
      {!showVoice && (
        <Animated.View style={{ transform: [{ scale: slotPop }] }}>
          <RoundActionButton
            key={presentation.role}
            guide={guideDefault}
            role={presentation.role}
            enabled={presentation.enabled}
            busy={presentation.role === 'stop' ? !!stopping : busy || changingModel}
            label={
              presentation.role === 'stop'
                ? stopping
                  ? t('正在请求停止', 'Stopping')
                  : t('停止本轮', 'Stop turn')
                : presentation.role === 'queue'
                  ? guideDefault
                    ? t('引导当前回复', 'Guide this turn')
                    : t('排队发送', 'Queue a message')
                  : queued && eligible
                    ? t('加入离线待发队列', 'Queue offline message')
                    : t('发送', 'Send')
            }
            hint={
              showSendModes
                ? t('长按选择发送方式', 'Hold to choose how to send')
                : undefined
            }
            onPress={handleSendPress}
            onLongPress={showSendModes ? handleSendLongPress : undefined}
          />
        </Animated.View>
      )}
    </View>
  )

  const backdropStyle = useMemo(
    () => ({
      paddingHorizontal: chatFrame.composerMargin + extraPad,
      paddingTop: tight ? 2 : 6,
      paddingBottom: tight ? 4 : chatFrame.composerBottom,
      gap: 6,
      backgroundColor: c.bg,
    }),
    [extraPad, tight, c.bg],
  )
  const cardStyle = useMemo(
    () => ({
      ...chatFrame.composer,
      borderColor: c.border,
      borderCurve: 'continuous' as const,
      backgroundColor: c.card,
      // Single constant lightweight shadow cached once by CoreAnimation (never re-rasterized on focus).
      boxShadow: dark ? undefined : '0 2px 6px rgba(10,20,40,0.05)',
      overflow: 'hidden' as const,
    }),
    [c.border, c.card, c.shadowStrong, dark],
  )
  const focusRingColor = dark ? 'rgba(255,255,255,0.22)' : 'rgba(28,28,30,0.18)'
  const placeholder =
    waiting || approvalActive
      ? t('先回复上方提示…', 'Reply above…')
      : offline
        ? t('离线草稿…', 'Offline draft…')
        : running
          ? guideDefault
            ? t('补充任务要求…', 'Guide this turn…')
            : t('排队发送…', 'Queue follow-up…')
          : t('说说要做的事', 'Ask Kivio')

  return (
    <View style={backdropStyle}>
      <PersistentHint picker={mode.picker} disabled={busy || recording} />
      {!!error && (
        <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" accessibilityRole="alert" style={{ color: c.danger, paddingHorizontal: 8 }}>
          {error}
        </Txt>
      )}
      {!plain && (
        <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" accessibilityLiveRegion="polite" style={{ paddingHorizontal: 8 }}>
          {t('含敏感内容 · 草稿仅暂存内存', 'Sensitive · draft kept in memory')}
        </Txt>
      )}
      {paused && (
        <View style={[styles.row, { backgroundColor: c.soft, borderRadius: corners.field, paddingHorizontal: 12, gap: 10, minHeight: 48 }]}>
          <History size={16} color={c.secondary} />
          <View accessibilityLiveRegion="polite" style={{ flex: 1, paddingVertical: 6 }}>
            <Txt kind="meta" style={{ color: c.text, fontWeight: '600' }}>
              {pausedItems.length > 1
                ? t(`${pausedItems.length} 条待发消息`, `${pausedItems.length} paused messages`)
                : t('待发消息已暂停', 'Queued message paused')}
            </Txt>
            <Txt kind="meta" numberOfLines={1}>{paused.text}</Txt>
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={() => recover(true)}
            disabled={busy || recording || editingFiles}
            style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', opacity: pressed || busy ? 0.6 : 1 })}
          >
            <Txt kind="meta" style={{ color: c.accent, fontWeight: '600' }}>
              {text && text !== paused.text ? t('追加到草稿', 'Add to draft') : t('继续编辑', 'Review')}
            </Txt>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('移除已暂停的消息', 'Dismiss paused message')}
            onPress={() => recover(false)}
            disabled={busy}
            hitSlop={5}
            style={({ pressed }) => ({ minWidth: 30, minHeight: 44, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.5 : 1 })}
          >
            <X size={16} color={c.secondary} />
          </Pressable>
        </View>
      )}
      {showOfflineNotice && plain && !paused && (
        <Txt kind="meta" style={{ paddingHorizontal: 8 }}>
          {queued && eligible
            ? t('已离线 · 短暂断线自动补发，重启后需确认', 'Offline · Retries briefly. Review after restart.')
            : t('当前离线 · 草稿已保存在本机', 'Offline · Draft saved on device')}
        </Txt>
      )}
      {!offline && !h.writable && (
        <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ paddingHorizontal: 8 }}>
          {t('只读模式 · 仅可保留草稿', 'Read-only · draft only')}
        </Txt>
      )}
      {!!chat?.archived && (
        <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ paddingHorizontal: 8 }}>
          {t('此对话已归档', 'Conversation archived')}
        </Txt>
      )}
      {recording && (
        <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ paddingHorizontal: 8, color: c.danger }}>
          {t('听写中 · 点停止结束', 'Dictating · tap stop')}
        </Txt>
      )}
      {loading ? (
        <View style={[styles.row, { paddingStart: 8 }]}>
          <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" accessibilityLiveRegion="polite" style={{ flex: 1, minWidth: 0 }}>
            {t('正在准备附件…', 'Preparing attachments…')}
          </Txt>
          <Button variant="plain" label={t('取消', 'Cancel')} onPress={cancelAttach} />
        </View>
      ) : uploadingTotal > 0 && uploaded < uploadingTotal ? (
        <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ paddingHorizontal: 8 }}>
          {t(
            '上传附件 ' + (uploaded + 1) + '/' + uploadingTotal,
            'Uploading ' + (uploaded + 1) + '/' + uploadingTotal,
          )}
        </Txt>
      ) : null}
      {canUndo && undo && (
        <View style={[styles.row, { paddingStart: 8 }]}>
          <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" accessibilityLiveRegion="polite" style={{ flex: 1, minWidth: 0 }}>
            {t('已移除 ', 'Removed ') + undo.name}
          </Txt>
          <Button variant="plain" label={t('撤销', 'Undo')} disabled={busy || editingFiles} onPress={restore} />
        </View>
      )}
      {!setOverlayPopover && popoverCard}
      {!!completion && (
        <Animated.View style={{ transform: [{ scale: completeSpring.scale }] }}>
          <Pressable
            {...completePress}
            onPressIn={() => {
              completePress.onPressIn?.()
              completeSpring.onPressIn()
            }}
            onPressOut={completeSpring.onPressOut}
            accessibilityRole="button"
            accessibilityLabel={t('从本对话补全为 ', 'Complete from this conversation with ') + completion}
            accessibilityHint={t('仅填入草稿', 'Inserts into your draft only')}
            style={({ pressed }) => [
              styles.row,
              {
                minHeight: 40,
                paddingHorizontal: 12,
                borderRadius: corners.pill,
                borderCurve: 'continuous',
                backgroundColor: pressed ? c.surface : undefined,
              },
            ]}
          >
            <History size={14} strokeWidth={1.75} color={c.muted} />
            <Txt numberOfLines={1} kind="meta" style={{ flex: 1 }}>
              {completion}
            </Txt>
            <Txt kind="meta" style={{ color: c.accent, fontWeight: '500' }}>
              {compact ? t('补全', 'Fill') : t('补全 · Tab', 'Fill · Tab')}
            </Txt>
          </Pressable>
        </Animated.View>
      )}

      <ComputerEditorRow reserve={dock}>
        <View style={cardStyle}>
          {!!quotedPassage && (
            <View
              style={[
                styles.row,
                {
                  marginHorizontal: 10,
                  marginTop: 9,
                  paddingLeft: 10,
                  paddingRight: 4,
                  paddingVertical: 6,
                  gap: 7,
                  borderRadius: corners.field,
                  borderCurve: 'continuous',
                  backgroundColor: c.surface,
                  borderLeftWidth: 2.5,
                  borderLeftColor: c.accent,
                },
              ]}
            >
              <MessageSquareQuote size={14} strokeWidth={1.85} color={c.accent} />
              <Txt
                kind="meta"
                numberOfLines={2}
                style={{ flex: 1, fontSize: 12.5, lineHeight: 17, color: c.secondary }}
              >
                {quotedPassage.replace(/\s+/g, ' ')}
              </Txt>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('移除引用', 'Remove quote')}
                onPress={() => {
                  feedback('select')
                  setQuotedPassage('')
                }}
                style={[styles.centered, { width: 28, height: 28, borderRadius: corners.pill }]}
              >
                <X size={14} strokeWidth={1.9} color={c.muted} />
              </Pressable>
            </View>
          )}

          {(!!uploads.length || !!skill) && (
            <ScrollView
              horizontal
              directionalLockEnabled
              keyboardShouldPersistTaps="handled"
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 8, paddingHorizontal: 10, paddingTop: 9, paddingBottom: 2 }}
            >
              {skill && (
                <Button
                  label={skill.name}
                  icon={X}
                  disabled={busy}
                  variant="secondary"
                  onPress={() => select(undefined)}
                />
              )}
              {uploads.map((f, i) => (
                <View
                  key={i}
                  style={[
                    styles.row,
                    {
                      backgroundColor: c.surface,
                      borderRadius: corners.inset,
                      borderCurve: 'continuous',
                      borderWidth: StyleSheet.hairlineWidth,
                      borderColor: c.border,
                      paddingLeft: 8,
                      paddingRight: 2,
                    },
                  ]}
                >
                  <AttachmentPreview file={f} index={i} show={show} />
                  <IconButton
                    icon={X}
                    size={15}
                    label={t('移除', 'Remove') + ' ' + f.name}
                    disabled={editingFiles || busy}
                    onPress={() => remove(i)}
                  />
                </View>
              ))}
            </ScrollView>
          )}

          <View style={[styles.row, { alignItems: 'flex-end' }]}>
            {attachBtn}
            <View style={{ flex: 1, minWidth: 0, justifyContent: 'center' }}>
              <TextInput
                ref={inputRef}
                disableFullscreenUI
                nativeID={completion ? 'kivio-completion' : undefined}
                autoComplete="off"
                importantForAutofill="no"
                multiline
                submitBehavior="newline"
                textBreakStrategy="simple"
                textAlignVertical="center"
                accessibilityLabel={placeholder}
                cursorColor={c.accent}
                selectionColor={c.accent}
                underlineColorAndroid="transparent"
                keyboardAppearance={dark ? 'dark' : 'light'}
                selection={forcedSelection}
                onFocus={handleInputFocus}
                onBlur={handleInputBlur}
                onSelectionChange={({ nativeEvent: { selection } }) => {
                  const pendingForced = forcedSelectionRef.current
                  if (pendingForced) {
                    if (selection.start === pendingForced.start && selection.end === pendingForced.end) {
                      forceSelection(undefined)
                    } else {
                      return
                    }
                  }
                  const nextCaret = selection.start === selection.end ? selection.end : -1
                  caretRef.current = nextCaret
                  if (shouldTrackCaretState(textRef.current, caretStateRef.current, nextCaret)) {
                    moveCaret(nextCaret)
                  }
                }}
                onKeyPress={(event) => {
                  if (completion && event.nativeEvent.key === 'Tab') {
                    event.preventDefault()
                    accept()
                  }
                }}
                value={text}
                onChangeText={(v) => {
                  if (completion && v === text + '\t') return accept()
                  if (forcedSelectionRef.current !== undefined) forceSelection(undefined)
                  const nextCaret =
                    caretRef.current === undefined || caretRef.current === text.length
                      ? v.length
                      : caretRef.current
                  caretRef.current = nextCaret
                  void edit(v)
                  const wantsSuggestions = focusedRef.current && mayTriggerComposerSuggestion(v)
                  if (wantsSuggestions) {
                    if (!tokenFocusActiveRef.current) setTokenFocusActive(true)
                    if (hasComposerTokenTrigger(v) || caretStateRef.current !== nextCaret) {
                      moveCaret(nextCaret)
                    }
                  } else if (tokenFocusActiveRef.current) {
                    setTokenFocusActive(false)
                  }
                  if (error) fail('')
                }}
                style={[
                  styles.body,
                  {
                    ...chatFrame.field,
                    maxHeight: editorHeight(text, viewport),
                    color: c.text,
                  },
                ]}
              />
              {!text.length && <ComposerHint label={placeholder} color={c.muted} />}
            </View>
            {trailingButtons}
          </View>
          <Animated.View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              composerStyles.focusRing,
              {
                borderRadius: chatFrame.composer.borderRadius - 1,
                borderColor: focusRingColor,
                opacity: focusVisual,
              },
            ]}
          />
        </View>
      </ComputerEditorRow>

      {menu !== undefined && (
        <Sheet
          visible={!menuDismissing}
          onDismiss={handleSheetDismiss}
          restoreFocus={restoreSheetFocusRef}
          title={
            file?.name ||
            (menu === 'skills'
              ? t('选择技能', 'Choose skill')
              : menu === 'sendMode'
                ? t('选择发送方式', 'Choose how to send')
                : t('添加到消息', 'Add to message'))
          }
          close={() => show(undefined)}
        >
          {menu === 'sendMode' ? (
            <>
              {canGuide && (
                <Row
                  icon={ArrowUp}
                  title={guideDefault ? t('引导（默认）', 'Guide (default)') : t('引导', 'Guide')}
                  subtitle={t('立即插入补充要求，不停止当前任务', 'Insert instructions without stopping this turn')}
                  onPress={() => submitFollowUp('steer')}
                />
              )}
              <Row
                icon={ListPlus}
                title={
                  guideDefault ? t('排队', 'Queue') : t('排队（默认）', 'Queue (default)')
                }
                subtitle={t(
                  '本轮回复完成后自动按序发出',
                  'Automatically sends right after the active turn finishes',
                )}
                onPress={() => submitFollowUp('queue')}
              />
              {presentation.canInterruptAndSend && (
                <Row
                  icon={Zap}
                  title={t('停止并发送', 'Stop and send')}
                  subtitle={t(
                    '停止当前正在执行的回复，并立刻发出此消息',
                    'Stops what the agent is doing and sends immediately',
                  )}
                  onPress={() => submitFollowUp('interrupt')}
                />
              )}
            </>
          ) : menu === 'add' ? (
            <>
              {hasContent && (
                <Row
                  title={t('继续听写', 'Dictate')}
                  icon={Mic}
                  onPress={() => {
                    show(undefined)
                    void speak()
                  }}
                />
              )}
              {canUpload ? (
                <>
                  <Row title={t('相册', 'Photos')} icon={Images} onPress={() => attach('photos')} />
                  <Row title={t('拍照', 'Take photo')} icon={Camera} onPress={() => attach('camera')} />
                  <Row
                    title={t('选取文件', 'Choose file')}
                    icon={FileText}
                    onPress={() => attach('files')}
                  />
                  <Row
                    title={t('粘贴剪贴板图片', 'Paste clipboard image')}
                    subtitle={hasClipboardImage ? t('剪贴板中有图片', 'Image ready in clipboard') : undefined}
                    icon={ClipboardPaste}
                    onPress={() => attach('clipboard')}
                  />
                </>
              ) : (
                <Row
                  title={t('当前电脑不支持附件，请更新电脑端。', 'Update the computer to send attachments.')}
                />
              )}
              {h.writable && (
                <>
                  <Row
                    title={t('斜杠命令 · / 命令与技能', 'Slash commands · /')}
                    icon={Slash}
                    onPress={() => {
                      show(undefined)
                      setTimeout(() => triggerQuickInsert('/'), 60)
                    }}
                  />
                  <Row
                    title={t('引用文件、Bot 或插件 · @', 'Mention file, Bot, or plugin · @')}
                    icon={AtSign}
                    onPress={() => {
                      show(undefined)
                      setTimeout(() => triggerQuickInsert('@'), 60)
                    }}
                  />
                  <Row title={t('选择技能', 'Choose skill')} icon={Stars} onPress={() => show('skills')} />
                </>
              )}
            </>
          ) : menu === 'skills' ? (
            <Skills
              host={h}
              onSelect={(s) => {
                select(s)
                show(undefined)
              }}
            />
          ) : file ? (
            <View style={[styles.pad, { gap: 12 }]}>
              <View style={[styles.row, { justifyContent: 'space-between', gap: 8 }]}>
                <Txt style={{ flex: 1 }}>
                  {file.mimeType + ' · ' + Math.ceil((file.base64.length * 0.75) / 1024) + ' KiB'}
                </Txt>
                {file.mimeType.startsWith('image/') && (
                  <Button
                    variant="secondary"
                    icon={copiedAttachmentImage ? Check : Copy}
                    label={copiedAttachmentImage ? t('已复制', 'Copied') : t('复制图片', 'Copy image')}
                    onPress={() => {
                      const raw = file.base64.replace(/\s+/g, '')
                      Clipboard.setImageAsync(raw)
                        .then(() => {
                          setCopiedAttachmentImage(true)
                          feedback('confirm')
                          notice(t('已复制图片', 'Image copied'))
                        })
                        .catch(() => notice(t('无法复制图片', 'Could not copy image')))
                    }}
                  />
                )}
              </View>
              {file.mimeType.startsWith('image/') && (
                <Image
                  resizeMode="contain"
                  source={{ uri: 'data:' + file.mimeType + ';base64,' + file.base64 }}
                  style={{ width: '100%', height: height / 2 }}
                />
              )}
            </View>
          ) : null}
        </Sheet>
      )}
    </View>
  )
}, sameComposerProps)
