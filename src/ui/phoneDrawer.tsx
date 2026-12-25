import { corners } from './corners'
import * as Clipboard from 'expo-clipboard'
import { chatLink } from './chatReference'
import { useBatchDrag } from './useBatchDrag'
import type { BatchSelection } from './phoneBatchSelection'
import { MotionPress as Pressable, usePopupTransition } from './phoneMotion'
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Animated,
  FlatList,
  Keyboard,
  Pressable as NativePressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type GestureResponderEvent,
} from 'react-native'
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Circle,
  Cloud,
  Download,
  Ellipsis,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderInput,
  Layers,
  Link2,
  ListChecks,
  Clock,
  Monitor,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  SquarePen,
  Trash2,
  Undo2,
  X,
  type LucideIcon,
} from 'lucide-react-native'
import { phone, type PhoneView, type PhoneGroup } from '../../modules/kivio-agent'
import { useDirectory, type Target } from './flow'
import { Logo, useKit } from './kit'
import { DirectoryTabs, type DirectoryTab } from './directoryTabs'
import {place,type Place} from './phonePlaces'
import { useKeyboardOpen } from './keyboardView'
import { Icon, row, useColors } from './phoneKit'
import { phoneSession, type LibraryEdit, type LibraryFields, type LibraryResume, type LibraryTarget } from './phoneDrafts'
import {
  editorFrame,
  editorLayout,
  folderPreview,
  organize,
  menuPlacement,
  remoteFolders,
  threadTitle,
  type Kind,
  type Shelf,
  type Thread,
} from './phoneLibrary'

type Location = { right: number; top: number; bottom: number }
type Option = { label: string; icon: LucideIcon; run: () => void; danger?: boolean; checked?: boolean }
type Popup = { at: Location; items: Option[]; heading?: string }
export type LibraryEditor = {
  draft?: LibraryEdit
  focus?: LibraryFields['focus']
  maxLength?: number
  title: string
  description?: string
  initial?: string
  instructions?: string
  danger?: boolean
  accept: string
  submit: (name: string, rules: string) => void
}
type Entry =
  | { key: string; type: 'header'; name: string; toggle: () => void; closed: boolean }
  | { key: string; type: 'more'; label: string; expanded: boolean; run: () => void }
  | {
      key: string
      type: 'item'
      label: string
      active?: boolean
      draft?: boolean
      expanded?: boolean
      pin?: boolean
      child?: boolean
      icon?: LucideIcon
      count?: number
      run: () => void
      menu?: (at: Location) => void
      chatId?: string
      checked?: boolean
    }

const api = phone!
function EditorCard({ editor, close, room, blocked }: {
  editor: LibraryEditor; close: () => void; room: { width: number; height: number }; blocked: boolean
}) {
  const c = useColors()
  const { t: tr } = useKit()
  const fields = Number(editor.initial !== undefined) + Number(editor.instructions !== undefined)
  const { compact, side, column, inset, gap, showTitle, inline } = editorLayout(room.width, room.height, fields)
  const instructions = useRef<React.ComponentRef<typeof TextInput>>(null)
  const [name, rename] = useState(editor.initial ?? '')
  const [rules, edit] = useState(editor.instructions ?? '')
  const invalid = blocked || (editor.initial !== undefined && !name.trim())
  const submit = () => {
    if (!invalid) editor.submit(name.trim(), rules.trim())
  }
  const input = {
    backgroundColor: c.surface,
    borderRadius: corners.field,
    paddingHorizontal: inline ? 6 : compact ? 10 : 14,
    ...(inline ? { flex: 1, minWidth: 0, height: 44 } : {}),
    fontSize: 16,
    color: c.text,
  }
  const action = {
    flex: 1, minHeight: compact ? 44 : 48, paddingHorizontal: compact ? 5 : 10, paddingVertical: compact ? 5 : 11,
    alignItems: 'center', justifyContent: 'center', borderRadius: corners.field,
  } as const
  return (
    <View style={{ flexShrink: 1, padding: inset, gap, flexDirection: side ? 'row' : 'column' }}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        style={side ? { flex: 1 } : { flexGrow: 0, flexShrink: 1 }}
        contentContainerStyle={inline ? { gap, flexDirection: 'row', flexGrow: 1 } : { gap }}
      >
        {showTitle && <Text accessibilityRole="header" style={{ fontSize: 18, fontWeight: '600', color: c.text }}>{editor.title}</Text>}
        {editor.description && (
          <Text style={{ fontSize: 15, color: c.sub, lineHeight: 22 }}>{editor.description}</Text>
        )}
        {editor.initial !== undefined && (
          <TextInput
            disableFullscreenUI
            autoFocus={editor.focus !== 'rules'}
            onFocus={() => editor.draft?.update({ focus: 'name' })}
            value={name}
            placeholder={tr("名称","Name")}
            accessibilityLabel={(showTitle ? '' : editor.title + ' · ') + tr("名称","Name")}
            placeholderTextColor={c.sub}
            returnKeyType={fields === 2 ? 'next' : 'done'}
            selectTextOnFocus={!editor.focus}
            maxLength={editor.maxLength ?? 48}
            onChangeText={(name) => { rename(name); editor.draft?.update({ name }) }}
            submitBehavior={fields === 2 ? 'submit' : 'blurAndSubmit'}
            onSubmitEditing={() => fields === 2 ? instructions.current?.focus() : submit()}
            style={[input, { minHeight: compact ? 44 : 48, paddingVertical: compact ? 5 : 10 }]}
          />
        )}
        {editor.instructions !== undefined && (
          <TextInput
            ref={instructions}
            autoFocus={editor.focus === 'rules'}
            onFocus={() => editor.draft?.update({ focus: 'rules' })}
            disableFullscreenUI
            multiline
            placeholder={inline ? tr('指令', 'Notes') : tr("项目指令（可选）","Project instructions (optional)")}
            accessibilityLabel={tr("项目指令","Project instructions")}
            maxLength={500}
            placeholderTextColor={c.sub}
            value={rules}
            onChangeText={(rules) => { edit(rules); editor.draft?.update({ rules }) }}
            style={[input, { minHeight: compact ? 44 : 92, maxHeight: side ? 48 : compact ? 84 : 144,
              textAlignVertical: side ? 'center' : 'top', paddingVertical: compact ? 5 : 12 }]}
          />
        )}
      </ScrollView>
      <View style={side ? { width: column, gap, flexDirection: inline ? 'row' : 'column' } : [row, { gap: 9 }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tr("取消","Cancel")}
          onPress={close}
          style={[action, { backgroundColor: c.surface }]}
        >
          {inline ? <X size={20} color={c.text} /> : <Text style={{ fontSize: 15, color: c.text }}>{tr("取消","Cancel")}</Text>}
        </Pressable>
        <Pressable
          disabled={invalid}
          accessibilityRole="button"
          accessibilityLabel={editor.accept}
          accessibilityState={{ disabled: invalid }}
          onPress={submit}
          style={[action, { backgroundColor: invalid ? c.surface : editor.danger ? c.danger : c.blue }]}
        >
          {inline ? <Check size={21} color={invalid ? c.sub : c.onAccent} /> :
            <Text adjustsFontSizeToFit={side} numberOfLines={side ? 2 : undefined}
              style={{ fontSize: 15, fontWeight: '600', color: invalid ? c.sub : c.onAccent, textAlign: 'center' }}>{editor.accept}</Text>}
        </Pressable>
      </View>
    </View>
  )
}

// Keep the editor outside the drawer's pan responder and translation. It must
// retain its fields if a rotation swaps the drawer for a pinned history list.
export function LibraryDialog({ editor, close, blocked, insets, pane }: {
  editor?: LibraryEditor
  close: () => void
  blocked: boolean
  insets: { top: number; bottom: number; left: number; right: number }
  pane?: number
}) {
  const c = useColors()
  const { reduceMotion } = useKit()
  const { shown, progress } = usePopupTransition(editor, reduceMotion)
  const [size, resize] = useState({ width: 0, height: 0 })
  if (!shown) return null
  const frame = editorFrame(size.width, size.height, pane)
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents={editor ? 'auto' : 'none'}
      accessibilityViewIsModal={!!editor} accessibilityElementsHidden={!editor}
      importantForAccessibility={editor ? 'auto' : 'no-hide-descendants'} onAccessibilityEscape={close}>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, {
        backgroundColor: 'rgba(10,16,26,.32)', opacity: progress,
      }]} />
      <NativePressable accessible={false} importantForAccessibility="no" style={StyleSheet.absoluteFill} onPress={close} />
      <View pointerEvents="box-none" style={{ position: 'absolute', ...insets }}
        onLayout={({ nativeEvent: { layout } }) => resize({ width: layout.width, height: layout.height })}>
        {size.width > 0 && (
          <View pointerEvents="box-none" style={{ left: frame.left, width: frame.width, flex: 1, justifyContent: 'center' }}>
            <Animated.View style={{
              maxHeight: '96%', backgroundColor: c.paper, borderRadius: corners.dialog, borderCurve: 'continuous',
              overflow: 'hidden', borderColor: c.line, borderWidth: StyleSheet.hairlineWidth,
              opacity: progress, transform: [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [.975, 1] }) }],
            }}>
              <EditorCard editor={shown} close={close} blocked={blocked || !editor}
                room={{ width: frame.width + 24, height: frame.height }} />
            </Animated.View>
          </View>
        )}
      </View>
    </View>
  )
}

function ContextMenu({ popup, width, height, enter }: { popup: Popup; width: number; height: number;enter:Animated.Value }) {
  const { c: palette } = useKit()
  const c = useColors()
  const required =
    popup.items.length * 46 + 14 + (popup.items.some((i) => i.danger) ? 9 : 0) + (popup.heading ? 36 : 0)
  const { flip, ...pos } = menuPlacement(width, height, popup.at, required)
  return (
    <Animated.View
      accessibilityRole="menu"
      style={{
        ...pos,
        position: 'absolute',
        borderRadius: corners.card,
        padding: 6,
        backgroundColor: c.paper,
        borderColor: palette.glassBorder,
        borderWidth: StyleSheet.hairlineWidth,
        boxShadow: '0 9px 24px -4px ' + palette.shadowStrong,
        opacity: enter,
        transformOrigin: flip ? 'right bottom' : 'right top',
        transform: [{ scale: enter.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1] }) }],
      }}
    >
      <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {popup.heading && (
          <Text
            numberOfLines={1}
            style={{
              fontSize: 13,
              color: c.sub,
              marginHorizontal: 12,
              height: 36,
              textAlignVertical: 'center',
            }}
          >
            {popup.heading}
          </Text>
        )}
        {popup.items.map(({ label, icon: Glyph, run, danger, checked }, i) => (
          <React.Fragment key={i}>
            {danger && (
              <View style={{ height: 1, marginVertical: 4, backgroundColor: c.line, marginHorizontal: 11 }} />
            )}
            <Pressable
              accessibilityRole="menuitem"
              onPress={run}
              style={({ pressed }) => [
                row,
                {
                  gap: 12,
                  minHeight: 46,
                  paddingHorizontal: 12,
                  borderRadius: corners.field,
                  backgroundColor: pressed ? c.pill : checked ? c.tint : 'transparent',
                },
              ]}
            >
              <Glyph color={danger ? c.danger : checked ? c.blue : c.text} size={18} strokeWidth={1.85} />
              <Text
                numberOfLines={1}
                style={{
                  flex: 1,
                  fontWeight: '500',
                  color: danger ? c.danger : checked ? c.blue : c.text,
                  fontSize: 15,
                }}
              >
                {label}
              </Text>
              {checked && <Check size={16} color={c.blue} />}
            </Pressable>
          </React.Fragment>
        ))}
      </ScrollView>
    </Animated.View>
  )
}

function DrawerRow({
  entry,
  locate,
  hold,
}: {
  entry: Entry
  locate: (view: React.ElementRef<typeof View> | null, show: (at: Location) => void) => void
  hold: (id: string, e: GestureResponderEvent) => void
}) {
  const c = useColors()
  const { t: tr } = useKit()
  const more = useRef<React.ElementRef<typeof View>>(null)
  if (entry.type === 'header') {
    const Arrow = entry.closed ? ChevronRight : ChevronDown
    return (
      <View style={[row, { paddingLeft: 6, marginTop: 4 }]}>
        <Pressable
          onPress={entry.toggle}
          accessibilityRole="button"
          accessibilityState={{ expanded: !entry.closed }}
          style={[row, { flex: 1, gap: 6, minHeight: 44 }]}
        >
          <Monitor size={16} color={c.sub} />
          <Text numberOfLines={1} style={{ color: c.sub, fontSize: 14, fontWeight: '600', flexShrink: 1 }}>
            {entry.name}
          </Text>
          <Arrow size={15} color={c.sub} />
        </Pressable>
      </View>
    )
  }
  if (entry.type === 'more')
    return (
      <Pressable
        onPress={entry.run}
        accessibilityRole="button"
        accessibilityState={{ expanded: entry.expanded }}
        style={({ pressed }) => [
          row,
          {
            minHeight: 44,
            paddingLeft: 34,
            borderRadius: corners.inset,
            backgroundColor: pressed ? c.pill : 'transparent',
          },
        ]}
      >
        <Text style={{ fontSize: 13.5, color: c.blue }}>{entry.label}</Text>
      </Pressable>
    )
  const selecting = entry.checked !== undefined
  const chatId = entry.chatId
  const highlighted = entry.checked ?? entry.active
  const color = highlighted ? c.blue : c.text
  const show = () => entry.menu && locate(more.current, entry.menu)
  return (
    <View
      style={[
        row,
        {
          marginTop: entry.icon ? 4 : chatId ? 1 : 0,
          marginBottom: chatId ? 1 : 0,
        },
      ]}
    >
      {/* Mount the radius with the tint. Android can flatten the initially transparent row. */}
      {highlighted && (
        <View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, {
            backgroundColor: c.tint,
            borderRadius: chatId ? corners.field : corners.inset,
            borderCurve: 'continuous',
          }]}
        />
      )}
      <Pressable
        accessibilityRole={selecting ? "checkbox" : "button"}
        accessibilityState={selecting ? { checked: entry.checked } : { selected: entry.active, expanded: entry.expanded }}
        accessibilityHint={selecting ? tr('轻点切换，长按后上下拖动可连续选择或取消', 'Tap to toggle. Hold and drag to select or clear several chats.')
          : chatId ? tr('长按进入多选，继续上下滑动可连续选择', 'Hold to select, then drag up or down to select more.') : undefined}
        onPress={entry.run}
        onLongPress={chatId ? e => hold(chatId, e) : entry.menu ? show : undefined}
        delayLongPress={chatId ? 280 : 320}
        style={({ pressed }) => [
          row,
          { flex: 1, gap: 9, minHeight: chatId ? 44 : 46, paddingLeft: 6, paddingRight: 2, opacity: pressed && !selecting ? 0.58 : 1 },
        ]}
      >
        {entry.icon ? <entry.icon size={19} color={entry.active ? c.blue : c.sub} /> :
          entry.child && (
            <View style={{ width: 19, alignItems: 'center' }}>
              <Circle size={6} color={entry.active ? c.blue : c.sub} fill={entry.active ? c.blue : c.sub} opacity={entry.active ? 1 : 0.44} />
            </View>
          )}
        <Text
          numberOfLines={1}
          ellipsizeMode={entry.icon ? 'middle' : 'tail'}
          style={{ flex: 1, fontSize: 15.5, color, fontWeight: highlighted ? '600' : entry.icon ? '500' : '400' }}
        >
          {entry.label}
        </Text>
        {entry.draft && <Text style={{ color: c.blue, fontSize: 12 }}>{tr("草稿","Draft")}</Text>}
        {entry.pin && <Pin size={13} color={c.sub} />}
        {entry.count !== undefined && <Text style={{ color: c.sub, fontSize: 13 }}>{entry.count}</Text>}
        {selecting && (
          <View pointerEvents="none" style={{ width: 35, alignItems: 'center', paddingRight: 5 }}>
            <View style={{
              width: 20, height: 20, borderRadius: 6, borderCurve: 'continuous',
              borderWidth: 1.5, borderColor: entry.checked ? c.blue : c.sub,
              backgroundColor: entry.checked ? c.blue : 'transparent',
              alignItems: 'center', justifyContent: 'center',
            }}>
              {entry.checked && <Check size={14} strokeWidth={3} color={c.onAccent} />}
            </View>
          </View>
        )}
      </Pressable>
      {entry.menu && (
        <Pressable
          ref={more}
          collapsable={false}
          accessibilityRole="button"
          accessibilityLabel={entry.label + tr("，更多操作",", more actions")}
          onPress={show}
          hitSlop={2}
          style={({ pressed }) => ({
            width: 44,
            height: 44,
            borderRadius: corners.pill,
            backgroundColor: pressed ? c.pill : 'transparent',
            alignItems: 'center',
            justifyContent: 'center',
          })}
        >
          <Ellipsis size={19} color={c.sub} />
        </Pressable>
      )}
    </View>
  )
}

export function PhoneDrawer({
  state,
  drafts,
  importCopy,
  go,
  desktop,
  workspace,
  select,
  refresh,
  disabled,
  onNew,
  onDelete,
  back,
  edit,
  resume,
}: {
  edit: (editor?: LibraryEditor) => void
  resume?: LibraryResume
  state: PhoneView
  importCopy:(host:import('../core').Host,target:import('../core/desktopImport').ImportTarget)=>void
  drafts: import('./phoneDrafts').PhoneDrafts
  go: (page: 'settings' | 'providers' | 'tasks' | 'bots' | 'permissions' | 'tools') => void
  desktop: (target?: Target) => void
  workspace: (at:Place)=>void
  select: (id?: string) => void
  refresh: () => Promise<void>
  disabled: boolean
  onNew: () => void
  onDelete: () => void
  back: React.MutableRefObject<null | (() => boolean)>
}) {
  const c = useColors()
  const { notice, feedback, t: tr, reduceMotion, settings, change: save } = useKit()
  const deletedBot = tr('历史对话', 'Past chat')
  const groupTitle = { project: tr('项目','project'), set: tr('集','set') }
  const createTitle = { project: tr('新建项目','New project'), set: tr('新建集','New set') }
  const directory = useDirectory()
  const box = useRef<React.ElementRef<typeof View>>(null)
  const [size, resize] = useState({ height: 0, width: 0 })
  const [query, setQuery] = useState('')
  const typing = useKeyboardOpen()
  // In a landscape IME the drawer may have only 140 dp left. Make room
  // before the first character is typed, including the empty search state.
  const shallow = size.height > 0 && size.height < 356
  const compact = typing && shallow
  const tab = settings.localDirectory ?? 'recent'
  const [inArchive, archive] = useState(false)
  const shelf: Shelf = inArchive ? 'archived' : tab
  const kind = shelf === 'project' || shelf === 'set' ? shelf : undefined
  const [folds, setFolds] = useState(new Map<string, boolean>())
  const [searchFolds, setSearchFolds] = useState(new Map<string, boolean>())
  const [popup, menu] = useState<Popup>()
  const [batch, pick] = useState<BatchSelection>()
  const multiple = batch?.ids
  const checked = useMemo(() => multiple && new Set(multiple), [multiple])
  const lock = useRef(false)
  const remote = useMemo(
    () => kind && !multiple
      ? directory.hosts.map((host) => ({ host, groups: remoteFolders(host, query, kind) }))
      : [],
    [directory.hosts, query, kind, !!multiple],
  )
  const { folders, children, flat, archived, term } = useMemo(
    () => organize(state, query, shelf, deletedBot),
    [state.history, state.groups, state.bots, query, shelf, deletedBot],
  )
  // Search may temporarily open a closed folder. Clearing the query must
  // restore the user's view, including any previous "collapse all" choice.
  const shown = term ? searchFolds : folds
  const adjust = term ? setSearchFolds : setFolds
  const opened = (key: string, fallback: boolean) => shown.get(key) ?? (term || fallback)
  const showRow = (key: string, value: boolean) => adjust((old) => new Map(old).set(key, value))
  function search(value: string) {
    setQuery(value)
    setSearchFolds((old) => old.size ? new Map() : old)
  }
  function focus(next: DirectoryTab) {
    archive(false)
    if (next !== tab) save({ localDirectory: next })
  }
  function close() {
    Keyboard.dismiss()
    edit(undefined)
    menu(undefined)
  }
  function intercept() {
    if (popup) {
      close()
      return true
    }
    if (multiple) {
      if (!gesture.cancel()) pick(undefined)
      return true
    }
    if (query) {
      search('')
      Keyboard.dismiss()
      return true
    }
    if (inArchive) {
      archive(false)
      return true
    }
    return false
  }
  back.current = intercept
  useEffect(
    () => () => {
      back.current = null
    },
    [back],
  )
  function locate(target: React.ElementRef<typeof View> | null, show: (at: Location) => void) {
    if (!target) return
    Keyboard.dismiss()
    feedback('select')
    target.measureInWindow((x, y, w, h) =>
      box.current?.measureInWindow((bx, by) => {
        if (w > 0 && h > 0) show({ top: y - by, bottom: y - by + h, right: x - bx + w })
      }),
    )
  }
  async function change(action: () => Promise<unknown>, message?: string, after?: () => void) {
    if (lock.current) return
    if (disabled) return notice(tr("请等待当前任务完成","Wait for the current task to finish."))
    lock.current = true
    try {
      await action()
      close()
      // A delayed library write may finish after a new selection has begun.
      if (batch) pick(current => current === batch ? undefined : current)
      await refresh()
      after?.()
      if (message) notice(message)
    } catch {
      notice(tr("操作未完成，请检查任务状态和存储空间","Check the task status and available storage."))
    } finally {
      lock.current = false
    }
  }
  function op(name: string, data: object, message?: string, after?: () => void) {
    void change(() => api.library(name, JSON.stringify(data)), message, after)
  }
  const option = (
    label: string,
    icon: LucideIcon,
    run: () => void,
    danger = false,
    checked = false,
  ): Option => ({ label, icon, run, danger, checked })
  function form(e: LibraryEditor, target?: LibraryTarget, restored?: LibraryFields) {
    menu(undefined)
    if (!target) return edit(e)
    const fields = restored ?? { name: e.initial ?? '', rules: e.instructions ?? '', focus: 'name' as const }
    const draft = phoneSession.library.start(state, target, fields)
    edit({ ...e, draft, focus: restored?.focus, initial: fields.name,
      instructions: e.instructions === undefined ? undefined : fields.rules })
  }
  function folderForm(kind: Kind, g?: PhoneGroup, ids?: string[], restored?: LibraryFields) {
    const title = groupTitle[kind]
    form({
      title: (g ? tr("编辑","Edit ") : tr("新建","New ")) + title,
      initial: g?.name ?? '',
      instructions: kind === 'project' ? (g?.instructions ?? '') : undefined,
      accept: g ? tr("保存","Save") : ids ? tr("创建并移动","Create and move") : tr("创建","Create"),
      submit: (name, instructions) => {
        if (
          state.groups.some(
            (f) => f.kind === kind && f.id !== g?.id && f.name.toLowerCase() === name.toLowerCase(),
          )
        )
          return notice(tr("名称已存在","Name already in use"))
        op(g ? 'edit' : 'create', { kind, id: g?.id, name, instructions, ids }, undefined, () => {
          if (!inArchive) focus(kind)
          search('')
        })
      },
    }, ids ? undefined : { kind, id: g?.id }, restored)
  }
  function renameChat(t: Thread, restored?: LibraryFields) {
    form({
      title: tr("重命名对话","Rename chat"),
      initial: t.title,
      maxLength: 60,
      accept: tr("保存","Save"),
      submit: (name) => void change(() => api.rename(t.id, name)),
    }, { kind: 'chat', id: t.id }, restored)
  }
  useLayoutEffect(() => {
    if (!resume) return
    const { target, fields } = resume
    if (target.kind === 'chat') {
      const thread = state.history.find((t) => t.id === target.id)
      if (thread) renameChat(thread, fields)
    } else {
      const group = state.groups.find((g) => g.id === target.id && g.kind === target.kind)
      if (group || !target.id) folderForm(target.kind, group, undefined, fields)
    }
  }, [resume])
  function groupMenu(at: Location, g: PhoneGroup) {
    const kind = groupTitle[g.kind]
    menu({
      at,
      items: [
        option(tr("新建对话","New chat"), SquarePen, () => op('new', { id: g.id }, undefined, onNew)),
        option(g.pinned ? tr("取消置顶","Unpin") : tr("置顶","Pin ") + kind, g.pinned ? PinOff : Pin, () =>
          op('pinGroup', { id: g.id, value: !g.pinned }),
        ),
        option(g.kind === 'project' ? tr("编辑项目","Edit project") : tr("重命名","Rename"), Pencil, () => folderForm(g.kind, g)),
        option(
          tr("移除","Remove ") + kind,
          Trash2,
          () =>
            form({
              title: tr(`移除「${g.name}」？`, `Remove “${g.name}”?`),
              description: tr("对话会保留，归档状态不变。","Chats will be kept. Archived chats stay archived."),
              accept: tr("移除","Remove"),
              danger: true,
              submit: () => op('remove', { id: g.id }),
            }),
          true,
        ),
      ],
    })
  }
  function move(at: Location, ids: string[]) {
    const current = ids.length === 1 ? state.history.find((t) => t.id === ids[0])?.folder : undefined
    const to = (id: string) =>
      op('move', { id, ids }, tr("已移动","Moved"), () => {
        if (inArchive) return
        const dest = state.groups.find((g) => g.id === id)
        focus(dest?.kind ?? 'recent')
        search('')
        if (dest) setFolds((old) => new Map(old).set('g' + dest.id, true))
      })
    menu({
      at,
      heading: tr("移动到","Move to"),
      items: [
        option(tr("新建项目","New project"), FolderPlus, () => folderForm('project', undefined, ids)),
        option(tr("新建集","New set"), Layers, () => folderForm('set', undefined, ids)),
        ...state.groups.map((g) =>
          option(g.name, g.kind === 'project' ? Folder : Layers, () => to(g.id), false, current === g.id),
        ),
        option(tr("移出分组","Remove from group"), FolderInput, () => to(''), false, current === ''),
      ],
    })
  }
  function remove(ids: string[]) {
    if (!ids.length || gesture.dragging) return
    const targets = [...ids]
    form({
      title: targets.length === 1 ? tr("删除这条对话？","Delete this chat?") : tr(`删除 ${targets.length} 条对话？`, `Delete ${targets.length} chats?`),
      description: tr("删除后无法恢复。","This can’t be undone."),
      accept: tr("删除","Delete"),
      danger: true,
      submit: () => {
        if (multiple && (targets.length !== liveTargets.current.size || targets.some(id => !liveTargets.current.has(id)))) {
          close()
          return notice(tr('选择范围已变化，请重新确认', 'Selection changed. Check the chats again.'))
        }
        op('delete', { ids: targets }, undefined, () => {
          if (targets.includes(state.id ?? '')) onDelete()
        })
      },
    })
  }
  function exportFile(ids: string[]) {
    void change(async () => {
      const result = await api.document(':chats:' + JSON.stringify(ids))
      if (result) notice(tr("已导出 Markdown","Markdown exported"))
    })
  }
  function threadMenu(at: Location, t: Thread) {
    const ids = [t.id]
    const copyLink = async () => {
      close()
      try {
        if (!(await Clipboard.setStringAsync(chatLink(t.id)))) throw new Error('COPY')
        feedback('confirm')
        notice(tr('已复制本机对话链接','Local chat link copied'))
      } catch {
        notice(tr('复制失败','Could not copy'))
      }
    }
    menu({
      at,
      items: [
        option(
          t.pinned ? tr("取消置顶","Unpin") : tr("置顶对话","Pin chat"),
          t.pinned ? PinOff : Pin,
          () => void change(() => api.pref('pin-' + t.id, t.pinned ? '0' : '1')),
        ),
        option(tr("重命名","Rename"), Pencil, () => renameChat(t)),
        ...(!t.bot && !t.archived ? [option(tr('复制对话链接','Copy chat link'), Link2, copyLink)] : []),
        option(tr('移动到…','Move to…'), FolderInput, () => move(at, ids)),
        option(tr("导出","Export"), Download, () => exportFile(ids)),
        option(tr("多选","Select"), ListChecks, () => {
          close()
          pick({ ids })
        }),
        option(t.archived ? tr("取消归档","Unarchive") : tr("归档","Archive"), t.archived ? ArchiveRestore : Archive, () =>
          op('archive', { ids, value: !t.archived }),
        ),
        option(tr("删除","Delete"), Trash2, () => remove(ids), true),
      ],
    })
  }
  const entries: Entry[] = []
  const addThread = (t: Thread, child = false) =>
    entries.push({
      key: 't' + t.id,
      chatId: t.id,
      type: 'item',
      label: threadTitle(t, state, deletedBot),
      active: t.id === state.id,
      child,
      pin: t.pinned,
      draft: t.id !== state.id && drafts.some(d => d.scope.id === t.id),
      checked: checked?.has(t.id),
      menu: multiple ? undefined : (at) => threadMenu(at, t),
      run: () => {
        if (!multiple) return select(t.id)
        if (!gesture.dragging) pick({
          ids: checked?.has(t.id) ? multiple.filter(i => i !== t.id) : [...multiple, t.id],
          previous: multiple,
        })
      },
    })
  const expandedGroups = new Map<string, boolean>()
  function preview<T extends { id: string }>(
    key: string, threads: readonly T[], add: (t: T) => void, selected?: string,
  ) {
    const token = 'more:' + key
    const expanded = !!shown.get(token)
    // Keep the rows above the pressed chat in place for the entire stroke.
    const { rows, more } = folderPreview(threads, term, expanded, selected)
    for (const t of rows) add(t)
    if (more) entries.push({
      key: token, type: 'more', expanded,
      label: expanded ? tr('收起更多对话', 'Show fewer chats') : tr('显示其余 ' + more + ' 条对话', 'Show ' + more + ' more'),
      run: () => showRow(token, !expanded),
    })
  }
  for (const g of folders) {
    const key = 'g' + g.id
    const chats = children.get(g.id) ?? []
    const expanded = !!chats.length && opened(key, !g.collapsed)
    if (chats.length) expandedGroups.set(key, expanded)
    entries.push({
      key,
      type: 'item',
      label: g.name,
      icon: g.kind === 'set' ? Layers : expanded ? FolderOpen : Folder,
      active: g.id === state.draftGroup,
      pin: g.pinned,
      count: chats.length,
      expanded: chats.length ? expanded : undefined,
      run: () => {
        if (!chats.length) {
          if (!multiple) op('new', { id: g.id }, undefined, onNew)
          return
        }
        // Selection and search are transient views. A native library write
        // would drop the selection and close the editor on refresh.
        if (multiple || term || disabled) return showRow(key, !expanded)
        op('collapse', { id: g.id, value: expanded }, undefined, () => setFolds((old) => {
          if (!old.has(key)) return old
          const next = new Map(old)
          next.delete(key)
          return next
        }))
      },
      menu: multiple ? undefined : (at) => groupMenu(at, g),
    })
    if (expanded) preview(key, chats, (t) => addThread(t, true), state.id)
  }
  for (const { host, groups } of remote) {
    if (!groups.length) continue
    const header = JSON.stringify(['remote', host.key, host.environmentId, host.hostKeyId, kind])
    const hidden = !opened(header, true)
    entries.push({
      key: header,
      type: 'header',
      name: host.label || host.machine,
      closed: hidden,
      toggle: () => showRow(header, hidden),
    })
    if (hidden) continue
    for (const { token, kind: groupKind, group, threads, target } of groups) {
      const expanded = !!threads.length && opened(token, false)
      if (threads.length) expandedGroups.set(token, expanded)
      const show = () => showRow(token, !expanded)
      const route = { hostId: host.key, phoneEnvironment: host.environmentId, phonePeer: host.hostKeyId }
      const open = () => workspace(place(host, groupKind, group.id))
      entries.push({
        key: token,
        type: 'item',
        icon: groupKind === 'set' ? Layers : expanded ? FolderOpen : Folder,
        label: group.name,
        count: threads.length,
        expanded: threads.length ? expanded : undefined,
        run: threads.length ? show : open,
        menu: (at) => menu({
          at,
          items: [
            ...(target ? [option(tr('新建电脑对话','New desktop chat'), SquarePen, () => {
              close()
              desktop({ ...target, ...route })
            })] : []),
            ...(threads.length ? [option(expanded ? tr('收起对话','Collapse chats') : tr('展开对话','Expand chats'),
              ListChecks, () => { close(); show() })] : []),
            ...(host.full ? [option(tr('导入到本机','Import to phone'), Download, () => {
              close()
              importCopy(host, { kind: groupKind, id: group.id })
            })] : []),
            option(tr('打开工作区','Open workspace'), Monitor, () => { close(); open() }),
          ],
        }),
      })
      if (expanded) preview(token, threads, (t) => {
        const openChat = () => desktop({ ...route, conversationId: t.id })
        entries.push({
          key: JSON.stringify([token, t.id]),
          type: 'item',
          child: true,
          label: t.title || tr('新对话', 'New chat'),
          pin: t.pinned,
          menu: (at) => menu({
            at, items: [
              ...(host.full ? [option(tr('导入到本机','Import to phone'), Download, () => {
                close()
                importCopy(host, { kind: 'chat', id: t.id })
              })] : []),
              option(tr('打开电脑对话','Open computer chat'), Monitor, () => { close(); openChat() }),
            ],
          }),
          run: openChat,
        })
      })
    }
  }
  const allClosed = !Array.from(expandedGroups.values()).some(Boolean)
  const toggleAll = () => {
    feedback('select')
    adjust((old) => {
      const next = new Map(old)
      for (const key of expandedGroups.keys()) next.set(key, allClosed)
      return next
    })
  }
  for (const t of flat) addThread(t)
  const visible = entries.flatMap(e => e.type === 'item' && e.chatId ? [e.chatId] : [])
  const gesture = useBatchDrag<Entry>(shelf, visible, batch, pick, () => feedback('select'))
  const liveTargets = useRef(new Set<string>())
  useLayoutEffect(() => { liveTargets.current = new Set(visible.filter(id => checked?.has(id))) })
  useLayoutEffect(() => () => liveTargets.current.clear(), [])
  const all = !!visible.length && visible.every(id => checked?.has(id))
  const selectLabel = all ? tr('取消全选','Deselect all')
    : kind ? tr('全选列表','Select all listed')
    : term ? tr('全选结果','All results')
    : inArchive ? tr('全选归档','All archived') : tr('全选列表','Select all')
  const actionsDisabled = !multiple?.length || gesture.dragging
  // Removing the focused search field during the first hold closes the IME
  // and moves the list mid-gesture. Swap footer actions only after release.
  const deferActions = !!multiple && typing && gesture.dragging
  const actionAnchor = { top: size.height - 60, bottom: size.height, right: size.width - 8 }
  const flyout=usePopupTransition(popup,reduceMotion)
  const overlay = !!popup
  // Keep both the shortcuts and tabs mounted. A change in viewport height
  // here would move the row being held and cancel the initial selection.
  const inactive = multiple ? {
    pointerEvents: 'none' as const, accessibilityElementsHidden: true,
    importantForAccessibility: 'no-hide-descendants' as const,
  } : undefined
  const shortcuts = !term && !compact && (
      <View
        {...inactive}
        style={[
          row,
          {
            backgroundColor: c.paper,
            borderRadius: corners.card,
            marginHorizontal: shallow ? 1 : 13,
            padding: 4,
            marginBottom: 8,
            opacity: multiple ? 0.54 : 1,
          },
        ]}
      >
        {(
          [
            { page: 'providers', label: tr('模型','Models'), icon: Cloud },
            { page: 'tasks', label: tr('定时任务','Schedules'), icon: Clock },
            { page: 'bots', label: 'Bots', icon: Bot },
          ] as const
        ).map(({ icon: Glyph, page, label }) => (
          <Pressable
            key={page}
            accessibilityRole="button"
            onPress={() => go(page)}
            style={({ pressed }) => ({
              flex: 1,
              gap: 5,
              borderRadius: corners.field,
              backgroundColor: pressed ? c.pill : 'transparent',
              paddingVertical: 9,
              minHeight: 48,
              justifyContent: 'center',
              alignItems: 'center',
            })}
          >
            <Glyph size={19} color={c.text} strokeWidth={1.8} />
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85} style={{ fontSize: 12.5, color: c.text, fontWeight: '500' }}>{label}</Text>
          </Pressable>
        ))}
      </View>
    )

  return (
    <View style={{ flex: 1 }} ref={box} collapsable={false} onLayout={(e) => resize(e.nativeEvent.layout)}
      onTouchStart={gesture.touchStart}
      onAccessibilityEscape={multiple ? intercept : undefined}>
      <View style={{ flex: 1 }} accessibilityElementsHidden={overlay} importantForAccessibility={overlay ? 'no-hide-descendants' : 'auto'}>
        {(!compact || (multiple && !deferActions)) && <View style={[row, { height: 44, paddingHorizontal: multiple ? 10 : 16, gap: multiple ? 5 : 10, marginBottom: 10 }]}>
          {multiple ? (
            <>
              <Icon icon={X} label={tr("退出多选","Exit selection")} onPress={intercept} />
              <Text style={{ flex: 1, fontSize: 16, fontWeight: '600', color: c.text }}
                accessibilityLiveRegion={gesture.dragging ? 'none' : 'polite'}
                numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.74}>
                {tr("已选","Selected")} {multiple.length}
              </Text>
              <Icon icon={Undo2} label={tr('撤销上次选择','Undo last selection')}
                disabled={gesture.dragging || !batch?.previous}
                onPress={() => { if (batch?.previous) pick({ ids: batch.previous }) }} />
              <Pressable accessibilityRole="button" accessibilityLabel={selectLabel + ' · ' + visible.length}
                disabled={!visible.length || gesture.dragging}
                style={{ minHeight: 44, justifyContent: 'center', maxWidth: '41%', opacity: visible.length ? 1 : 0.45 }}
                onPress={() => pick({ ids: all ? [] : visible, previous: multiple })}>
                <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.72} style={{ fontSize: 14, color: c.blue }}>
                  {selectLabel} ({visible.length})
                </Text>
              </Pressable>
            </>
          ) : (
            <>
              <Logo size={30} />
              <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 21, fontWeight: '700', color: c.text, flex: 1 }}>Kivio</Text>
              <Icon icon={SquarePen} label={tr("新建对话","New chat")} fill={c.paper} onPress={() => select()} />
            </>
          )}
        </View>}
        {!shallow && shortcuts}
        {(!compact || size.height >= 182) && (
          <View {...inactive}>
          {inArchive ? (
            <View style={[row, { paddingHorizontal: 10, gap: 6, minHeight: 46 }]}>
              <Icon icon={ArrowLeft} width={44} label={tr('返回最近', 'Back to recent')} onPress={() => archive(false)} />
              <Text accessibilityRole="header" numberOfLines={1} style={{ fontSize: 16, color: c.text, fontWeight: '600', flexShrink: 1 }}>
                {tr('已归档', 'Archived chats')}
              </Text>
              <Text style={{ color: c.sub, fontSize: 13 }}>{archived}</Text>
            </View>
          ) : (
            <DirectoryTabs value={tab} onChange={focus} compact={shallow || size.width < 340}>
              {kind ? (
                <>
                  {!!expandedGroups.size && (
                    <Icon
                      icon={allClosed ? ChevronsUpDown : ChevronsDownUp}
                      label={allClosed ? tr('展开全部', 'Expand all') : tr('收起全部', 'Collapse all')}
                      width={40} size={18} color={c.sub} onPress={toggleAll}
                    />
                  )}
                  <Icon icon={kind === 'project' ? FolderPlus : Plus} label={createTitle[kind]}
                    width={40} size={19} color={c.sub} onPress={() => folderForm(kind)} />
                </>
              ) : archived > 0 && (
                <Icon icon={Archive} label={tr('查看归档', 'View archive')}
                  width={40} size={18} color={c.sub} onPress={() => archive(true)} />
              )}
            </DirectoryTabs>
          )}
          </View>
        )}
        <View style={{ flex: 1 }} {...gesture.area}>
          <FlatList
            {...gesture.list}
            key={shelf}
            data={entries}
            style={{ flex: 1 }}
            contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 18 }}
            keyboardShouldPersistTaps="handled"
            keyExtractor={(e) => e.key}
            initialNumToRender={16}
            windowSize={5}
            showsVerticalScrollIndicator={false}
            renderItem={({ item }) => <DrawerRow entry={item} locate={locate} hold={gesture.begin} />}
            ListEmptyComponent={
              <Text style={{ color: c.sub, textAlign: 'center', fontSize: 14, padding: 18 }}>
                {term ? tr('没有匹配结果','No matches')
                  : inArchive ? tr('暂无归档','No archived chats')
                  : kind === 'project' ? tr('暂无项目', 'No projects yet')
                  : kind === 'set' ? tr('暂无集', 'No sets yet')
                  : tr('暂无对话','No chats yet')}
              </Text>
            }
            ListHeaderComponent={shallow && shortcuts ? shortcuts : undefined}
          />
        </View>
        <View pointerEvents={deferActions ? 'none' : 'auto'} style={[row, { gap: 7, paddingTop: 8, paddingHorizontal: 13 }]}>
          {multiple && !deferActions ? (
            <>
              {(
                [
                  [FolderInput, tr("移动","Move"), () => move(actionAnchor, multiple)],
                  [Download, tr("导出","Export"), () => exportFile(multiple)],
                  [
                    shelf === 'archived' ? ArchiveRestore : Archive,
                    shelf === 'archived' ? tr("恢复","Restore") : tr("归档","Archive"),
                    () => op('archive', { ids: multiple, value: shelf !== 'archived' }),
                  ],
                  [Trash2, tr("删除","Delete"), () => remove(multiple)],
                ] as const
              ).map(([Glyph, label, run]) => (
                <Pressable
                  key={label}
                  disabled={actionsDisabled}
                  accessibilityState={{ disabled: actionsDisabled }}
                  accessibilityRole="button"
                  onPress={run}
                  style={{
                    flex: 1,
                    alignItems: 'center',
                    height: 44,
                    justifyContent: 'center',
                    gap: 2,
                    opacity: actionsDisabled ? 0.42 : 1,
                  }}
                >
                  <Glyph size={20} color={Glyph === Trash2 ? c.danger : c.text} />
                  <Text numberOfLines={1} adjustsFontSizeToFit style={{ maxHeight: 20, fontSize: 13, color: Glyph === Trash2 ? c.danger : c.text }}>{label}</Text>
                </Pressable>
              ))}
            </>
          ) : (
            <>
              <View
                style={[
                  row,
                  {
                    flex: 1,
                    gap: 7,
                    paddingLeft: 12,
                    paddingRight: 3,
                    minHeight: 44,
                    backgroundColor: c.paper,
                    borderRadius: corners.field,
                  },
                ]}
              >
                <Search size={17} color={c.sub} />
                <TextInput
                  disableFullscreenUI
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="search"
                  accessibilityLabel={tr('搜索对话', 'Search chats')}
                  placeholder={inArchive ? tr('搜索归档', 'Search archive')
                    : kind === 'project' ? tr('搜索项目和对话', 'Search projects and chats')
                    : kind === 'set' ? tr('搜索集和对话', 'Search sets and chats')
                    : tr('搜索对话', 'Search chats')}
                  placeholderTextColor={c.sub}
                  value={query}
                  onChangeText={search}
                  style={{ minHeight: 44, fontSize: 14, color: c.text, flex: 1, paddingHorizontal: 0 }}
                />
                {!!query && (
                  <Icon label={tr("清除搜索","Clear search")} icon={X} width={34} size={15} onPress={() => search('')} />
                )}
              </View>
              <Icon label={tr("权限管理","Permissions")} fill={c.paper} icon={ShieldCheck} onPress={() => go('permissions')} />
              <Icon label={tr("设置","Settings")} fill={c.paper} icon={Settings} onPress={() => go('settings')} />
            </>
          )}
        </View>
      </View>
      {flyout.shown && (
        <View style={StyleSheet.absoluteFill} accessibilityViewIsModal={overlay} pointerEvents={overlay?'auto':'none'} importantForAccessibility={overlay?'auto':'no-hide-descendants'}>
          <NativePressable
            accessibilityRole="button"
            accessibilityLabel={tr('关闭操作','Dismiss')}
            style={StyleSheet.absoluteFill}
            onPress={close}
          />
          <ContextMenu popup={flyout.shown} width={size.width} height={size.height} enter={flyout.progress} />
        </View>
      )}
    </View>
  )
}
