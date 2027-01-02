import React, { memo, useEffect, useMemo, useRef, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { Infinity as InfinityIcon, X } from 'lucide-react-native'
import { PersistentMark } from './effortLens'
import type { Chat } from '../core/types'
import { useKit, type Translate } from './kit'
import { formatElapsed, useElapsedMillis } from './motionClock'
import { chatFrame } from './chatLayout'
import { MotionPress, type MenuItem } from './phoneMotion'
import {
  persistentDuration,
  isPersistentCommand,
  persistentCommand,
  persistentRestriction,
  removePersistentCommand,
  type PersistentIssue,
  type PersistentPicker,
} from './persistentMode'

export function persistentHelp(issue: PersistentIssue, t: Translate) {
  switch (issue) {
    case 'multiple': return t('请先切换为单模型回复。', 'Choose a single reply model first.')
    case 'plan': return t('请先退出计划模式。', 'Leave Plan mode first.')
    case 'bot': return t('机器人对话不支持持续模式。', 'Persistent is unavailable in bot conversations.')
    default: return t('请写下要持续推进的任务。', 'Describe the task for Persistent mode.')
  }
}

// Keep the mode with the live editor. Only publish changes to the switch,
// never keystrokes, to the header and model picker.
export function usePersistentDraft(
  scope: string,
  runtime: Pick<Chat, 'agentId' | 'botId' | 'plan' | 'replyModelCount'>,
  available: boolean,
  text: string,
  edit: (next: string, immediate: boolean) => Promise<void>,
) {
  const [armed, arm] = useState<string>()
  const current = useRef({ scope, text })
  current.current = { scope, text }
  const builtin = runtime.agentId === 'builtin'
  const command = builtin && isPersistentCommand(text)
  const restriction = persistentRestriction(runtime)
  const enabled = available && builtin && !runtime.botId
  const selected = enabled && !command && !restriction && armed === scope
  useEffect(() => {
    if (!selected) arm(undefined)
  }, [selected, scope])

  const picker = useMemo<PersistentPicker | undefined>(() => {
    if (!enabled && !command) return
    return {
      scope, active: selected || command, restriction,
      toggle() {
        if (current.current.scope !== scope) return
        if (command) {
          if (isPersistentCommand(current.current.text)) void edit(removePersistentCommand(current.current.text), true)
        } else if (!restriction) arm(selected ? undefined : scope)
      },
    }
  }, [scope, command, enabled, selected, restriction, edit])

  return {
    picker, selected, command,
    onSent: () => arm(value => value === scope ? undefined : value),
    expandAlias: () => { void edit(persistentCommand, true) },
  }
}

export function persistentAction(picker: PersistentPicker | undefined, t: Translate): MenuItem | undefined {
  if (!picker) return
  return {
    icon: InfinityIcon,
    label: picker.active ? t('关闭持续模式', 'Turn off Persistent') : t('持续模式', 'Persistent'),
    detail: picker.restriction
      ? persistentHelp(picker.restriction, t)
      : t('仅本轮持续推进并复查结果，可能消耗更多 token。', 'Keep working and verify this turn. May use more tokens.'),
    disabled: !!picker.restriction && !picker.active,
    run: picker.toggle,
  }
}

export function PersistentToggle({ picker }: { picker: PersistentPicker }) {
  const { c, feedback, t, notice } = useKit()
  const action = persistentAction(picker, t)!
  return (
    <MotionPress
      accessibilityRole="switch"
      accessibilityState={{ checked: picker.active, disabled: action.disabled }}
      accessibilityLabel={t('持续模式，仅本轮', 'Persistent for this turn')}
      accessibilityHint={action.detail}
      onPress={() => {
        if (action.disabled) return notice(action.detail!)
        feedback('select')
        picker.toggle()
      }}
      style={({ pressed }) => [styles.toggle, { backgroundColor: pressed ? c.hover : 'transparent', opacity: action.disabled ? 0.45 : 1 }]}
    >
      {picker.active ? <PersistentMark /> : <InfinityIcon size={21} strokeWidth={2.2} color={c.muted} />}
    </MotionPress>
  )
}

export function PersistentHint({ picker, disabled }: { picker?: PersistentPicker; disabled?: boolean }) {
  const { dark, c, t, feedback } = useKit()
  if (!picker?.active) return null
  const ink = picker.restriction ? c.warning : dark ? '#d2aafa' : '#7441bc'
  return (
    <MotionPress
      accessibilityRole="button"
      accessibilityLabel={t('关闭持续模式', 'Turn off Persistent')}
      disabled={disabled}
      onPress={() => { feedback('select'); picker.toggle() }}
      style={({ pressed }) => [styles.hint, { backgroundColor: pressed ? c.hover : dark ? '#d2aafa17' : '#7441bc0e' }]}
    >
      <PersistentMark />
      <Text numberOfLines={2} style={[styles.label, { color: ink }]}>
        {picker.restriction ? persistentHelp(picker.restriction, t) : t('持续模式 · 仅本轮', 'Persistent · This turn only')}
      </Text>
      <X size={15} color={ink} strokeWidth={1.9} />
    </MotionPress>
  )
}

export const PersistentStatus = memo(function PersistentStatus({
  startedAt, stopping, clock = 'units',
}: { startedAt: number; stopping: boolean; clock?: 'units' | 'short' | 'hidden' }) {
  const compact = clock !== 'units'
  const { c, t, zh } = useKit()
  const elapsed = useElapsedMillis(startedAt)
  const duration = elapsed == null ? undefined : persistentDuration(elapsed, zh)
  const label = stopping ? t('正在停止', 'Stopping') : t('处理中', 'Processing')
  return (
    <View style={[styles.status, compact && { gap: 6 }]} accessible
      accessibilityLabel={[t('持续模式', 'Persistent'), label, duration].filter(Boolean).join(' · ')}>
      <PersistentMark running={!stopping} />
      <Text numberOfLines={1} maxFontSizeMultiplier={1.35}
        style={[chatFrame.statusText, { color: c.text, flexShrink: 1 }]}>{label}</Text>
      {elapsed != null && clock !== 'hidden' && (
        <Text numberOfLines={1} maxFontSizeMultiplier={1.35}
          style={[chatFrame.statusText, styles.clock, { color: c.text, borderLeftColor: c.text + '33' },
            compact && { paddingLeft: 6, marginLeft: 0 }]}>
          {compact ? formatElapsed(elapsed) : duration}
        </Text>
      )}
    </View>
  )
})

const styles = StyleSheet.create({
  toggle: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 22, marginRight: -6 },
  hint: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 12,
    minHeight: 38, borderRadius: 20, marginHorizontal: 6, marginBottom: 5, paddingVertical: 5 },
  status: { flexDirection: 'row', alignItems: 'center', flexShrink: 1, minWidth: 0, gap: 9, paddingVertical: 4 },
  label: { fontSize: 13, fontWeight: '500', lineHeight: 18, flexShrink: 1 },
  clock: { marginLeft: 3, paddingLeft: 12, borderLeftWidth: 1 },
})
