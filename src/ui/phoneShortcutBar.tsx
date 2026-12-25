import { useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ReservePaneSwipe } from './paneGesture'
import { Keyboard, ScrollView, Text, View } from 'react-native'
import { ArrowUpRight, FileText, FolderOpen, Image, Library, MessageSquare, Sparkles, X } from 'lucide-react-native'
import { library } from '../core'
import { corners } from './corners'
import type { Selection } from './foldInput'
import { useKit } from './kit'
import { MotionPress } from './phoneMotion'
import {
  offeredToken, resolveShortcut, shortcutChoices, shortcutKey, type ComposerShortcuts,
} from './phoneComposerShortcuts'

const icons = { document: FileText, image: Image, library: Library, project: FolderOpen }
const idle = () => () => {}
const noCopies = () => undefined
const localShelves = () => library.snapshot().shelves

// Inline suggestions keep the native editor focused. An old touch must not
// attach a different item after the cursor, skill book or conversation changes.
export function usePhoneShortcutBar(actions: ComposerShortcuts | undefined, input: string,
  edit: (text: string) => void, select: (offset: number) => void) {
  const { c, t, feedback } = useKit()
  const reserveSwipe = useContext(ReservePaneSwipe)
  const [range, move] = useState<Selection>()
  const [dismissed, hide] = useState(false)
  const current = useRef({ actions, input, range })
  useLayoutEffect(() => {
    current.current = { actions, input, range }
    return () => { current.current.actions = undefined }
  })
  useLayoutEffect(() => { hide(false) }, [actions?.owner, input])
  useLayoutEffect(() => { move(undefined) }, [actions?.owner])
  const token = actions && !dismissed ? offeredToken(actions, input, range) : undefined
  const lookup = token?.trigger === '@' && token.query && actions?.references
  const shelves = useSyncExternalStore(lookup ? library.subscribe : idle, lookup ? localShelves : noCopies)
  if (!token || !actions || (token.trigger === '/' && !actions.book && !actions.commands)) return { move }
  const rows = shortcutChoices(actions, input, token, shelves)
  const owner = actions.owner
  function pick(key: string) {
    const { actions: active, input: text, range: selection } = current.current
    if (!token || !active?.current()) return
    const result = resolveShortcut(active, text, selection, { key, owner, text: input, token }, lookup ? localShelves() : undefined)
    if (!result) return
    const { item, draft, caret } = result
    if (item.kind === 'skill' && !active.choose(item.skill)) return
    feedback('select')
    if (item.kind === 'chat-list') {
      const query = active.zh ? '@对话' : '@chat'
      edit(draft.slice(0, caret) + query + draft.slice(caret))
      requestAnimationFrame(() => { if (current.current.actions?.owner === owner) select(caret + query.length) })
      return
    }
    if (item.kind === 'chat') {
      Keyboard.dismiss()
      active.reviewChat?.(item, draft)
      return
    }
    hide(true)
    if (item.kind === 'command') {
      active.open(item.command)
      return
    }
    edit(draft)
    if (item.kind === 'copy') {
      active.review(item.device, item.key)
      return
    }
    if (item.kind === 'reference') {
      Keyboard.dismiss()
      active.attach(item.source)
      return
    }
    requestAnimationFrame(() => {
      if (current.current.actions?.owner === owner && current.current.input === draft) select(caret)
    })
  }
  const message = token.trigger === '@' && !actions.references
    ? t('请先移除已有附件或结束当前选择', 'Remove the current attachment or selection first')
    : t('没有匹配项，换个关键词试试', 'No matches. Try a different word.')
  const bar = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 12, paddingRight: 6, height: 60 }}>
      {!rows.length ? (
        <Text accessibilityLiveRegion="polite" numberOfLines={2} style={{ flex: 1, color: c.secondary, fontSize: 13 }}>
          {message}
        </Text>
      ) : (
        <ScrollView
          key={token.trigger + token.query}
          horizontal
          onTouchStart={reserveSwipe}
          style={{ flex: 1 }}
          contentContainerStyle={{ gap: 7, alignItems: 'center' }}
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {rows.map(item => {
            const Icon = item.kind === 'skill' ? Sparkles : item.kind === 'command' ? ArrowUpRight
              : item.kind === 'copy' ? FileText : item.kind === 'reference' ? icons[item.source] : MessageSquare
            const key = shortcutKey(item)
            const action = item.kind === 'skill' ? t('选择技能', 'Choose skill')
              : item.kind === 'command' ? t('打开', 'Open') : item.kind === 'copy' || item.kind === 'chat' ? t('预览', 'Preview') : t('引用', 'Attach')
            return (
              <MotionPress key={key} accessibilityRole="button"
                accessibilityLabel={[action, item.title, item.detail].join(' · ')}
                onPress={() => pick(key)}
                style={({ pressed }) => ({
                  flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12,
                  height: 52, borderRadius: corners.field, backgroundColor: pressed ? c.hover : c.surface,
                })}>
                <Icon size={16} color={c.accent} />
                <View style={{ maxWidth: 164, gap: 2 }}>
                  <Text numberOfLines={1} style={{ color: c.text, fontSize: 14, fontWeight: '500' }}>{item.title}</Text>
                  <Text numberOfLines={1} style={{ color: c.secondary, fontSize: 12 }}>{item.detail}</Text>
                </View>
              </MotionPress>
            )
          })}
        </ScrollView>
      )}
      <MotionPress accessibilityRole="button" accessibilityLabel={t('关闭建议', 'Dismiss suggestions')}
        onPress={() => hide(true)} style={{ width: 40, height: 44, alignItems: 'center', justifyContent: 'center' }}>
        <X size={17} color={c.muted} />
      </MotionPress>
    </View>
  )
  return { bar, move }
}
