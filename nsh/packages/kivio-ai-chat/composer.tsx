// Unified 2-row AI Chat Composer capsule:
// - Multiline `nsh/base` Input
// - Live `/` `$` `@` autocomplete popover (commands, skills, files, bots, plugins/MCP, projects, threads)
// - Quoted passage preview bar with dismiss
// - Attachment strip with remove + Picker (photos / files + image compression toggle)
// - Active-turn Follow-up Queue bar (count badge, interrupt-and-send, edit/reorder/remove)
// - Runtime/model pill button & Send / Queue / Stop button
import { Image, Picker, Scroll, Text, View, computed, effect, linkedSignal, signal, type InputRef } from 'nsh'
import { Button, Input, Sheet, Switch } from 'nsh/base'
import type { Bot, Group, Thread, Upload } from '../../src/core/types'
import {
  applyComposerToken,
  buildMentionSuggestions,
  buildSlashSuggestions,
  findActiveComposerToken,
  insertTriggerAtCursor,
  isTokenAtMessageStart,
  popoverGroupLabel,
  resolveSendPresentation,
  type ActionCommandId,
  type ComposerPluginEntry,
  type MentionSuggestion,
  type QueuedFollowUp,
  type SlashSuggestion,
} from './composerTokens'
import { currentPalette, isImageName, safeHaptic, tr } from './utils'

export interface AiComposerProps {
  value?: string
  defaultValue?: string
  placeholder?: string
  uploads?: Upload[]
  quotedText?: string
  running?: boolean
  busy?: boolean
  disabled?: boolean
  canStop?: boolean
  canQueueWhileRunning?: boolean
  canDock?: boolean
  canTerminal?: boolean
  canUpload?: boolean
  canUsage?: boolean
  hasMessages?: boolean
  runtimeLabel?: string
  queuedFollowUps?: readonly QueuedFollowUp[]
  skills?: readonly { id: string; name: string; description?: string; argumentHint?: string }[]
  externalCommands?: readonly {
    name: string
    slash: string
    description?: string
    argumentHint?: string
    isSkill?: boolean
  }[]
  bots?: readonly Bot[]
  currentBotId?: string
  threads?: readonly Thread[]
  currentThreadId?: string
  projects?: readonly Group[]
  plugins?: readonly ComposerPluginEntry[]
  files?: readonly { path: string; dir: boolean }[]
  zh?: boolean
  testID?: string
  onChangeText?: (text: string) => void
  onSend: (payload: { text: string; uploads: Upload[]; quotedText?: string; skillId?: string }) => void
  onQueueFollowUp?: (payload: { text: string; uploads: Upload[]; quotedText?: string; skillId?: string }) => void
  onStop?: () => void
  onInterruptAndSend?: (item?: QueuedFollowUp) => void
  onEditQueued?: (item: QueuedFollowUp) => void
  onMoveQueued?: (itemId: string, direction: 'up' | 'down') => void
  onRemoveQueued?: (itemId: string) => void
  onOpenQueueSheet?: () => void
  onClearQuote?: () => void
  onAddUploads?: (uploads: Upload[]) => void
  onRemoveUpload?: (index: number) => void
  onActionCommand?: (actionId: ActionCommandId) => void
  onOpenRuntimePicker?: () => void
  onMentionQueryChange?: (query: string) => void
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64')
  }
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!)
  return btoa(binary)
}

async function fileToUpload(file: File, fallbackName: string, fallbackMime: string): Promise<Upload> {
  const buf = await file.arrayBuffer()
  return {
    name: file.name || fallbackName,
    mimeType: file.type || fallbackMime,
    base64: uint8ToBase64(new Uint8Array(buf)),
  }
}

export function AiComposer(props: AiComposerProps) {
  const c = () => currentPalette()
  const internalText = signal(props.value ?? props.defaultValue ?? '')
  const text = computed(() => (props.value !== undefined ? props.value : internalText()))
  const isEmptyText = computed(() => text().length === 0)
  const cursorPos = linkedSignal(() => text().length)
  const selectedSkillId = linkedSignal<string | undefined>(() => {
    const _empty = isEmptyText()
    return undefined
  })
  const selectedSkillName = linkedSignal<string | undefined>(() => {
    const _empty = isEmptyText()
    return undefined
  })
  const attachSheetOpen = signal(false)
  const compressImages = signal(true)
  const pickingFiles = signal(false)
  const attachError = signal('')
  const dismissedTokenKey = signal<string | null>(null)
  let inputRef: InputRef | null = null

  const setText = (next: string, nextCursor?: number) => {
    if (props.value === undefined) internalText.set(next)
    props.onChangeText?.(next)
    cursorPos.set(nextCursor ?? next.length)
    dismissedTokenKey.set(null)
  }

  const activeToken = computed(() => {
    const val = text()
    const pos = Math.min(cursorPos(), val.length)
    const tok = findActiveComposerToken(val, pos)
    if (!tok) return null
    const key = `${tok.trigger}:${tok.start}:${tok.query}`
    if (dismissedTokenKey() === key) return null
    return tok
  })

  // Notify parent when `@` mention query changes (so host can fetch workspace files)
  effect(() => {
    const tok = activeToken()
    if (tok && tok.trigger === '@') {
      props.onMentionQueryChange?.(tok.query)
    }
  })

  const slashSuggestions = computed<SlashSuggestion[]>(() => {
    const tok = activeToken()
    if (!tok || (tok.trigger !== '/' && tok.trigger !== '$')) return []
    return buildSlashSuggestions({
      trigger: tok.trigger,
      query: tok.query,
      atMessageStart: isTokenAtMessageStart(text(), tok),
      zh: props.zh !== false && props.zh !== undefined ? props.zh : false,
      canDock: props.canDock !== false,
      canTerminal: props.canTerminal !== false,
      canUpload: props.canUpload !== false,
      canUsage: props.canUsage !== false,
      hasMessages: props.hasMessages !== false,
      skills: props.skills ?? [],
      externalCommands: props.externalCommands ?? [],
    })
  })

  const mentionSuggestions = computed<MentionSuggestion[]>(() => {
    const tok = activeToken()
    if (!tok || tok.trigger !== '@') return []
    return buildMentionSuggestions({
      query: tok.query,
      zh: Boolean(props.zh),
      bots: props.bots ?? [],
      currentBotId: props.currentBotId,
      threads: props.threads ?? [],
      currentThreadId: props.currentThreadId,
      projects: props.projects ?? [],
      plugins: props.plugins ?? [],
      files: props.files ?? [],
    })
  })

  const showPopover = computed(() => {
    const tok = activeToken()
    if (!tok) return false
    if (tok.trigger === '@') return mentionSuggestions().length > 0
    return slashSuggestions().length > 0
  })

  const uploads = computed(() => props.uploads ?? [])
  const queued = computed(() => props.queuedFollowUps ?? [])

  const hasContent = computed(
    () => Boolean(text().trim() || uploads().length > 0 || props.quotedText?.trim()),
  )

  const sendPresentation = computed(() =>
    resolveSendPresentation({
      running: Boolean(props.running),
      canStop: props.canStop !== false,
      canQueueWhileRunning: props.canQueueWhileRunning !== false,
      hasContent: hasContent(),
      eligibleWhenIdle: !props.disabled,
      busy: Boolean(props.busy),
      editingFiles: pickingFiles(),
    }),
  )

  const handleSelectSlash = (item: SlashSuggestion) => {
    const tok = activeToken()
    if (!tok) return
    safeHaptic('selection')
    if (item.kind === 'action' && item.actionId) {
      const applied = applyComposerToken(text(), tok, '')
      setText(applied.text, applied.cursor)
      if (item.actionId === 'attach') {
        attachSheetOpen.set(true)
      } else {
        props.onActionCommand?.(item.actionId)
      }
      return
    }
    if (item.skillId) {
      selectedSkillId.set(item.skillId)
      selectedSkillName.set(item.skillName ?? item.label)
    }
    const applied = applyComposerToken(text(), tok, item.slash)
    setText(applied.text, applied.cursor)
    inputRef?.focus()
  }

  const handleSelectMention = (item: MentionSuggestion) => {
    const tok = activeToken()
    if (!tok) return
    safeHaptic('selection')
    const applied = applyComposerToken(text(), tok, item.insert)
    setText(applied.text, applied.cursor)
    inputRef?.focus()
  }

  const triggerInsert = (ch: '/' | '@') => {
    safeHaptic('selection')
    const res = insertTriggerAtCursor(text(), ch, cursorPos())
    setText(res.text, res.cursor)
    inputRef?.focus()
  }

  const submitCurrent = () => {
    const pres = sendPresentation()
    if (!pres.enabled) return
    if (pres.role === 'stop') {
      safeHaptic('warning')
      props.onStop?.()
      return
    }
    const payload = {
      text: text().trim(),
      uploads: uploads().slice(),
      ...(props.quotedText?.trim() ? { quotedText: props.quotedText.trim() } : {}),
      ...(selectedSkillId() ? { skillId: selectedSkillId() } : {}),
    }
    safeHaptic('light')
    if (pres.role === 'queue' && props.onQueueFollowUp) {
      props.onQueueFollowUp(payload)
    } else {
      props.onSend(payload)
    }
    if (props.value === undefined) {
      internalText.set('')
      cursorPos.set(0)
    }
    selectedSkillId.set(undefined)
    selectedSkillName.set(undefined)
  }

  const pickPhotos = async () => {
    pickingFiles.set(true)
    attachError.set('')
    try {
      const picked = await Picker.pickImages({
        limit: 8,
        maxDimension: compressImages() ? 1600 : undefined,
      })
      const encoded: Upload[] = []
      for (let i = 0; i < picked.length; i++) {
        const img = picked[i]!
        encoded.push(await fileToUpload(img.file, `photo-${i + 1}.jpg`, 'image/jpeg'))
      }
      if (encoded.length > 0) {
        props.onAddUploads?.(encoded)
        attachSheetOpen.set(false)
      }
    } catch (err) {
      attachError.set(err instanceof Error ? err.message : String(err))
    } finally {
      pickingFiles.set(false)
    }
  }

  const pickDocuments = async () => {
    pickingFiles.set(true)
    attachError.set('')
    try {
      const picked = await Picker.pickFiles({ multiple: true })
      const encoded: Upload[] = []
      for (let i = 0; i < picked.length; i++) {
        const entry = picked[i]!
        if (entry.file && entry.status === 'read') {
          encoded.push(await fileToUpload(entry.file, entry.name || `file-${i + 1}`, entry.type || 'application/octet-stream'))
        }
      }
      if (encoded.length > 0) {
        props.onAddUploads?.(encoded)
        attachSheetOpen.set(false)
      }
    } catch (err) {
      attachError.set(err instanceof Error ? err.message : String(err))
    } finally {
      pickingFiles.set(false)
    }
  }

  const mentionKindBadge = (kind: MentionSuggestion['kind']) => {
    switch (kind) {
      case 'file':
        return tr(props.zh, '文件', 'File')
      case 'bot':
        return 'Bot'
      case 'plugin':
        return tr(props.zh, '插件', 'Plugin')
      case 'project':
        return tr(props.zh, '项目', 'Project')
      case 'thread':
        return tr(props.zh, '对话', 'Thread')
    }
  }

  return (
    <View
      testID={props.testID ?? 'ai-composer'}
      style={{
        width: '100%',
        paddingHorizontal: 10,
        paddingTop: 4,
        paddingBottom: 8,
        gap: 6,
      }}
    >
      {/* Live `/` `$` `@` Autocomplete Popover */}
      <If when={showPopover()}>
        <View
          testID={props.testID ? `${props.testID}-popover` : 'composer-popover'}
          style={{
            borderRadius: 16,
            backgroundColor: c().elevated,
            borderWidth: 1,
            borderColor: c().border,
            overflow: 'hidden',
            maxHeight: 240,
          }}
        >
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingHorizontal: 12,
              paddingVertical: 7,
              backgroundColor: c().surface,
              borderBottomWidth: 1,
              borderColor: c().border,
            }}
          >
            <Text style={{ fontSize: 11.5, fontWeight: '700', color: c().muted }}>
              {activeToken()
                ? popoverGroupLabel(activeToken()!.trigger, mentionSuggestions(), Boolean(props.zh))
                : ''}
            </Text>
            <Button
              accessibilityLabel={tr(props.zh, '收起建议', 'Dismiss suggestions')}
              onPress={() => {
                const tok = activeToken()
                if (tok) dismissedTokenKey.set(`${tok.trigger}:${tok.start}:${tok.query}`)
              }}
              style={{ paddingHorizontal: 6, paddingVertical: 2 }}
            >
              <Text style={{ fontSize: 12, color: c().muted }}>✕</Text>
            </Button>
          </View>

          <Scroll style={{ maxHeight: 204 }} contentStyle={{ padding: 6, gap: 3 }}>
            <If when={activeToken()?.trigger === '@'}>
              <Each of={mentionSuggestions()} key={(m) => m.id}>
                {(item) => (
                  <Button
                    testID={props.testID ? `${props.testID}-sug-${item().id}` : `composer-sug-${item().id}`}
                    accessibilityLabel={item().label}
                    onPress={() => handleSelectMention(item())}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 10,
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      borderRadius: 10,
                    }}
                  >
                    <View
                      style={{
                        paddingHorizontal: 6,
                        paddingVertical: 2,
                        borderRadius: 6,
                        backgroundColor: item().kind === 'thread' ? c().indigoSoft : c().soft,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 11,
                          fontWeight: '600',
                          color: item().kind === 'thread' ? c().indigo : c().accent,
                        }}
                      >
                        {mentionKindBadge(item().kind)}
                      </Text>
                    </View>
                    <View style={{ flex: 1, gap: 1 }}>
                      <Text style={{ fontSize: 14, fontWeight: '600', color: c().text, numberOfLines: 1 }}>
                        {item().label}
                      </Text>
                      <If when={Boolean(item().subtitle)}>
                        <Text style={{ fontSize: 12, color: c().muted, numberOfLines: 1 }}>
                          {item().subtitle}
                        </Text>
                      </If>
                    </View>
                  </Button>
                )}
              </Each>
            </If>

            <If when={activeToken()?.trigger === '/' || activeToken()?.trigger === '$'}>
              <Each of={slashSuggestions()} key={(s) => s.id}>
                {(item) => (
                  <Button
                    testID={props.testID ? `${props.testID}-sug-${item().id}` : `composer-sug-${item().id}`}
                    accessibilityLabel={item().title}
                    onPress={() => handleSelectSlash(item())}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 10,
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      borderRadius: 10,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 14,
                        fontWeight: '700',
                        color: item().kind === 'skill' ? c().indigo : c().accent,
                      }}
                    >
                      {item().title}
                    </Text>
                    <Text style={{ flex: 1, fontSize: 12.5, color: c().secondary, numberOfLines: 1 }}>
                      {item().description}
                    </Text>
                    <Text style={{ fontSize: 11, color: c().muted }}>{item().category}</Text>
                  </Button>
                )}
              </Each>
            </If>
          </Scroll>
        </View>
      </If>

      {/* Active-Turn Follow-up Queue Bar */}
      <If when={queued().length > 0}>
        <View
          testID={props.testID ? `${props.testID}-queue-bar` : 'composer-queue-bar'}
          style={{
            borderRadius: 14,
            backgroundColor: c().surface,
            borderWidth: 1,
            borderColor: c().softLine,
            paddingHorizontal: 12,
            paddingVertical: 8,
            gap: 6,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <View
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: 999,
                  backgroundColor: c().soft,
                }}
              >
                <Text style={{ fontSize: 11.5, fontWeight: '700', color: c().accent }}>
                  {tr(props.zh, `待发送 ${queued().length}`, `${queued().length} queued`)}
                </Text>
              </View>
              <Text style={{ fontSize: 12.5, color: c().secondary, numberOfLines: 1 }}>
                {queued()[0]?.text || tr(props.zh, '[附件]', '[Attachment]')}
              </Text>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <If when={Boolean(props.onInterruptAndSend && props.canStop !== false)}>
                <Button
                  accessibilityLabel={tr(props.zh, '打断并立即发送', 'Interrupt and send')}
                  onPress={() => {
                    safeHaptic('medium')
                    props.onInterruptAndSend?.(queued()[0])
                  }}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: 999,
                    backgroundColor: c().prominent,
                  }}
                >
                  <Text style={{ fontSize: 11.5, fontWeight: '600', color: c().onProminent }}>
                    {tr(props.zh, '立即发送', 'Send now')}
                  </Text>
                </Button>
              </If>
              <If when={Boolean(props.onOpenQueueSheet)}>
                <Button
                  accessibilityLabel={tr(props.zh, '管理队列', 'Manage queue')}
                  onPress={() => props.onOpenQueueSheet?.()}
                  style={{ paddingHorizontal: 6, paddingVertical: 4 }}
                >
                  <Text style={{ fontSize: 12, fontWeight: '600', color: c().accent }}>
                    {tr(props.zh, '管理', 'Manage')}
                  </Text>
                </Button>
              </If>
            </View>
          </View>

          <Each of={queued().slice(0, 3)} key={(item) => item.id}>
            {(item, idx) => (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  paddingTop: 4,
                  borderTopWidth: 1,
                  borderColor: c().border,
                }}
              >
                <Text style={{ flex: 1, fontSize: 12.5, color: c().text, numberOfLines: 1 }}>
                  {idx() + 1}. {item().text || tr(props.zh, '[附件]', '[Attachment]')}
                </Text>
                <If when={Boolean(props.onMoveQueued) && idx() > 0}>
                  <Button onPress={() => props.onMoveQueued?.(item().id, 'up')} style={{ paddingHorizontal: 4 }}>
                    <Text style={{ fontSize: 12, color: c().muted }}>↑</Text>
                  </Button>
                </If>
                <If when={Boolean(props.onMoveQueued) && idx() < queued().length - 1}>
                  <Button onPress={() => props.onMoveQueued?.(item().id, 'down')} style={{ paddingHorizontal: 4 }}>
                    <Text style={{ fontSize: 12, color: c().muted }}>↓</Text>
                  </Button>
                </If>
                <If when={Boolean(props.onEditQueued)}>
                  <Button onPress={() => props.onEditQueued?.(item())} style={{ paddingHorizontal: 5 }}>
                    <Text style={{ fontSize: 11.5, color: c().accent }}>{tr(props.zh, '编辑', 'Edit')}</Text>
                  </Button>
                </If>
                <If when={Boolean(props.onRemoveQueued)}>
                  <Button onPress={() => props.onRemoveQueued?.(item().id)} style={{ paddingHorizontal: 4 }}>
                    <Text style={{ fontSize: 12, color: c().muted }}>✕</Text>
                  </Button>
                </If>
              </View>
            )}
          </Each>
        </View>
      </If>

      {/* Unified 2-Row Squircle Capsule */}
      <View
        style={{
          borderRadius: 22,
          backgroundColor: c().card,
          borderWidth: 1,
          borderColor: c().border,
          paddingTop: 8,
          paddingBottom: 8,
          paddingHorizontal: 10,
          gap: 6,
        }}
      >
        {/* Quoted Passage Preview Bar */}
        <If when={Boolean(props.quotedText?.trim())}>
          <View
            testID={props.testID ? `${props.testID}-quote-bar` : 'composer-quote-bar'}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              paddingHorizontal: 10,
              paddingVertical: 7,
              borderRadius: 12,
              backgroundColor: c().surface,
              borderLeftWidth: 3,
              borderColor: c().accent,
            }}
          >
            <Text style={{ flex: 1, fontSize: 12.5, lineHeight: 17, color: c().secondary, numberOfLines: 2 }}>
              {props.quotedText}
            </Text>
            <Button
              testID={props.testID ? `${props.testID}-quote-dismiss` : 'composer-quote-dismiss'}
              accessibilityLabel={tr(props.zh, '移除引用', 'Remove quote')}
              onPress={() => {
                safeHaptic('selection')
                props.onClearQuote?.()
              }}
              style={{ paddingHorizontal: 6, paddingVertical: 2 }}
            >
              <Text style={{ fontSize: 13, color: c().muted }}>✕</Text>
            </Button>
          </View>
        </If>

        {/* Attachment Strip */}
        <If when={uploads().length > 0}>
          <Scroll horizontal scrollbar={false} contentStyle={{ flexDirection: 'row', gap: 8, paddingVertical: 2 }}>
            <Each of={uploads()} key={(u, i) => `${u.name}-${i}`}>
              {(upload, idx) => {
                const isImg = () => isImageName(upload().name, upload().mimeType)
                const dataSrc = () =>
                  isImg() && upload().base64
                    ? `data:${upload().mimeType || 'image/jpeg'};base64,${upload().base64}`
                    : undefined
                return (
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 6,
                      paddingLeft: 8,
                      paddingRight: 6,
                      paddingVertical: 5,
                      borderRadius: 11,
                      backgroundColor: c().surface,
                      borderWidth: 1,
                      borderColor: c().border,
                    }}
                  >
                    <If when={Boolean(dataSrc())}>
                      <Image
                        src={dataSrc()!}
                        style={{ width: 24, height: 24, borderRadius: 5, objectFit: 'cover' }}
                      />
                    </If>
                    <Text style={{ fontSize: 12.5, color: c().text, maxWidth: 120, numberOfLines: 1 }}>
                      {upload().name}
                    </Text>
                    <If when={Boolean(props.onRemoveUpload)}>
                      <Button
                        accessibilityLabel={tr(props.zh, `移除 ${upload().name}`, `Remove ${upload().name}`)}
                        onPress={() => props.onRemoveUpload?.(idx())}
                        style={{ paddingHorizontal: 4, paddingVertical: 2 }}
                      >
                        <Text style={{ fontSize: 12, color: c().muted }}>✕</Text>
                      </Button>
                    </If>
                  </View>
                )
              }}
            </Each>
          </Scroll>
        </If>

        {/* Active Skill Chip */}
        <If when={Boolean(selectedSkillName())}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                paddingHorizontal: 9,
                paddingVertical: 3,
                borderRadius: 999,
                backgroundColor: c().indigoSoft,
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: '600', color: c().indigo }}>
                ${selectedSkillName()}
              </Text>
              <Button
                onPress={() => {
                  selectedSkillId.set(undefined)
                  selectedSkillName.set(undefined)
                }}
              >
                <Text style={{ fontSize: 11, color: c().indigo }}>✕</Text>
              </Button>
            </View>
          </View>
        </If>

        {/* Row 1: Multiline Input */}
        <Input
          ref={(r) => {
            inputRef = r
          }}
          testID={props.testID ? `${props.testID}-input` : 'composer-input'}
          value={text()}
          placeholder={
            props.placeholder ||
            (props.running
              ? tr(props.zh, '继续输入以排队追问…', 'Type a follow-up to queue…')
              : tr(props.zh, '发消息、输入 / 命令或 @ 引用…', 'Message, / command, or @ mention…'))
          }
          multiline
          readonly={Boolean(props.disabled)}
          submitBehavior="submit"
          onChange={(e) => {
            setText(e.value, e.value.length)
          }}
          onSelectionChange={(e) => {
            cursorPos.set(e.end)
          }}
          onSubmit={() => {
            submitCurrent()
          }}
          style={{
            minHeight: 38,
            maxHeight: 132,
            paddingHorizontal: 6,
            paddingVertical: 6,
            fontSize: 15.5,
            lineHeight: 22,
            color: c().text,
          }}
        />

        {/* Row 2: Controls + Runtime Pill + Send/Stop */}
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            paddingTop: 2,
          }}
        >
          {/* Left triggers */}
          <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <If when={props.canUpload !== false}>
              <Button
                testID={props.testID ? `${props.testID}-attach` : 'composer-attach'}
                accessibilityLabel={tr(props.zh, '添加附件', 'Attach files or photos')}
                disabled={Boolean(props.disabled)}
                onPress={() => {
                  safeHaptic('selection')
                  attachSheetOpen.set(true)
                }}
                style={{
                  flexShrink: 0,
                  width: 34,
                  height: 34,
                  borderRadius: 17,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: c().surface,
                  borderWidth: 1,
                  borderColor: c().border,
                }}
              >
                <Text style={{ fontSize: 17, fontWeight: '600', color: c().text }}>+</Text>
              </Button>
            </If>

            <Button
              testID={props.testID ? `${props.testID}-slash-btn` : 'composer-slash-btn'}
              accessibilityLabel={tr(props.zh, '插入命令', 'Insert slash command')}
              disabled={Boolean(props.disabled)}
              onPress={() => triggerInsert('/')}
              style={{
                flexShrink: 0,
                width: 32,
                height: 32,
                borderRadius: 16,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: c().surface,
              }}
            >
              <Text style={{ fontSize: 14, fontWeight: '700', color: c().secondary }}>/</Text>
            </Button>

            <Button
              testID={props.testID ? `${props.testID}-mention-btn` : 'composer-mention-btn'}
              accessibilityLabel={tr(props.zh, '插入引用', 'Insert mention')}
              disabled={Boolean(props.disabled)}
              onPress={() => triggerInsert('@')}
              style={{
                flexShrink: 0,
                width: 32,
                height: 32,
                borderRadius: 16,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: c().surface,
              }}
            >
              <Text style={{ fontSize: 14, fontWeight: '700', color: c().secondary }}>@</Text>
            </Button>

            <If when={Boolean(props.runtimeLabel)}>
              <Button
                testID={props.testID ? `${props.testID}-runtime` : 'composer-runtime'}
                accessibilityLabel={tr(props.zh, '切换代理与模型', 'Switch agent & model')}
                onPress={() => {
                  safeHaptic('selection')
                  props.onOpenRuntimePicker?.()
                }}
                style={{
                  flexShrink: 1,
                  minWidth: 0,
                  overflow: 'hidden',
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 4,
                  maxWidth: 185,
                  height: 32,
                  paddingHorizontal: 10,
                  borderRadius: 999,
                  backgroundColor: c().surface,
                  borderWidth: 1,
                  borderColor: c().border,
                }}
              >
                <Text
                  style={{
                    flexShrink: 1,
                    fontSize: 12.5,
                    fontWeight: '500',
                    color: c().secondary,
                    numberOfLines: 1,
                    textOverflow: 'ellipsis',
                  }}
                >
                  {props.runtimeLabel}
                </Text>
                <Text style={{ flexShrink: 0, fontSize: 11, color: c().muted }}>▾</Text>
              </Button>
            </If>
          </View>

          {/* Right action button: Send / Queue / Stop */}
          <Button
            testID={props.testID ? `${props.testID}-send` : 'composer-send'}
            accessibilityLabel={
              sendPresentation().role === 'stop'
                ? tr(props.zh, '停止生成', 'Stop generation')
                : sendPresentation().role === 'queue'
                  ? tr(props.zh, '加入追问队列', 'Queue follow-up')
                  : tr(props.zh, '发送消息', 'Send message')
            }
            disabled={!sendPresentation().enabled}
            onPress={submitCurrent}
            style={{
              flexShrink: 0,
              height: 36,
              minWidth: 36,
              paddingHorizontal: sendPresentation().role === 'queue' ? 12 : 0,
              borderRadius: 18,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor:
                sendPresentation().role === 'stop'
                  ? c().danger
                  : sendPresentation().enabled
                    ? c().prominent
                    : c().hover,
            }}
          >
            <Text
              style={{
                fontSize: sendPresentation().role === 'queue' ? 12.5 : 16,
                fontWeight: '700',
                color:
                  sendPresentation().role === 'stop'
                    ? '#ffffff'
                    : sendPresentation().enabled
                      ? c().onProminent
                      : c().muted,
              }}
            >
              {sendPresentation().role === 'stop'
                ? '■'
                : sendPresentation().role === 'queue'
                  ? tr(props.zh, '排队 ↑', 'Queue ↑')
                  : '↑'}
            </Text>
          </Button>
        </View>
      </View>

      {/* Attachment Sheet (Picker photos / files + compression toggle) */}
      <Sheet
        open={attachSheetOpen()}
        onOpenChange={(e) => attachSheetOpen.set(e.open)}
        side="bottom"
        closeOnSwipe
        grabber
        accessibilityLabel={tr(props.zh, '添加附件', 'Add attachments')}
        popupStyle={{
          backgroundColor: c().elevated,
          borderTopLeftRadius: 24,
          borderTopRightRadius: 24,
          padding: 16,
          gap: 12,
        }}
        backdropStyle={{ backgroundColor: c().scrim }}
      >
        <Text style={{ fontSize: 16, fontWeight: '600', color: c().text }}>
          {tr(props.zh, '添加附件', 'Add attachments')}
        </Text>

        <If when={Boolean(attachError())}>
          <Text style={{ fontSize: 12.5, color: c().danger }}>{attachError()}</Text>
        </If>

        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button
            disabled={pickingFiles()}
            onPress={() => void pickPhotos()}
            style={{
              flex: 1,
              minHeight: 48,
              borderRadius: 14,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: c().surface,
              borderWidth: 1,
              borderColor: c().border,
            }}
          >
            <Text style={{ fontSize: 14.5, fontWeight: '600', color: c().text }}>
              {tr(props.zh, '🖼 选择图片', '🖼 Pick photos')}
            </Text>
          </Button>
          <Button
            disabled={pickingFiles()}
            onPress={() => void pickDocuments()}
            style={{
              flex: 1,
              minHeight: 48,
              borderRadius: 14,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: c().surface,
              borderWidth: 1,
              borderColor: c().border,
            }}
          >
            <Text style={{ fontSize: 14.5, fontWeight: '600', color: c().text }}>
              {tr(props.zh, '📎 选择文件', '📎 Pick files')}
            </Text>
          </Button>
        </View>

        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingHorizontal: 12,
            paddingVertical: 10,
            borderRadius: 12,
            backgroundColor: c().surface,
          }}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ fontSize: 14, fontWeight: '500', color: c().text }}>
              {tr(props.zh, '压缩图片', 'Compress images')}
            </Text>
            <Text style={{ fontSize: 12, color: c().muted }}>
              {tr(props.zh, '上传前自动缩放以加快发送', 'Resize large photos before uploading')}
            </Text>
          </View>
          <Switch
            checked={compressImages()}
            accessibilityLabel={tr(props.zh, '压缩图片', 'Compress images')}
            onChange={(e) => compressImages.set(e.checked)}
            trackClass="w-11 h-6 rounded-full bg-border checked:bg-primary p-0.5"
            thumbClass="w-5 h-5 rounded-full bg-card"
          />
        </View>
      </Sheet>
    </View>
  )
}
