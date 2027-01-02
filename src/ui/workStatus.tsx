import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import { Animated, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native'
import { CheckCircle2, FileText, ListTodo, X } from 'lucide-react-native'
import type { TodoItem } from '../core/types'
import { useKit } from './kit'
import { useScreenFocused } from './motionClock'
import { AnchorPopup, MotionPress } from './phoneMotion'
import type { AnchorRect } from './popupPlacement'
import { todoProgress } from './todoProgress'
import { chatFrame, workStatusLayout } from './chatLayout'
import { PersistentStatus } from './persistent'

export type RunningStatus = { runId: string; startedAt: number; stopping: boolean }

// Keep a 44dp hit area. Only the inset surface lights up, leaving space
// between the selection, the floating panel and the composer below.
function StatusButton({ label, onPress, expanded, children }: {
  label: string; onPress: () => void; expanded?: boolean; children: ReactNode
}) {
  const { c, dark, reduceMotion } = useKit()
  const [pressed, setPressed] = useState(false)
  const active = pressed || !!expanded
  const [opacity] = useState(() => new Animated.Value(0))
  useEffect(() => {
    if (reduceMotion) return opacity.setValue(Number(active))
    const animation = Animated.timing(opacity, {
      toValue: Number(active), duration: 90, useNativeDriver: true, isInteraction: false,
    })
    animation.start()
    return () => animation.stop()
  }, [active, opacity, reduceMotion])
  return (
    <MotionPress accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={expanded == null ? undefined : { expanded }}
      onPress={onPress} onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)}
      style={styles.button}>
      <Animated.View pointerEvents="none" style={[styles.selection, {
        opacity, backgroundColor: dark ? '#ffffff19' : '#1717170d',
      }]} />
      {children}
    </MotionPress>
  )
}

const TodoIndicator = memo(function TodoIndicator({ items, compact }: {
  items: TodoItem[]; compact: boolean
}) {
  const { c, t, feedback } = useKit()
  const trigger = useRef<React.ComponentRef<typeof View>>(null)
  const [anchor, setAnchor] = useState<AnchorRect>()
  const focused = useScreenFocused()
  const { width, height } = useWindowDimensions()
  useEffect(() => { setAnchor(undefined) }, [focused, width, height])
  const { total, completed, resolved } = todoProgress(items)
  const count = `${completed}/${total}`
  const title = resolved ? t('完成', 'Done') : t('待办', 'Todo')
  const Icon = resolved ? CheckCircle2 : ListTodo
  const open = () => {
    const node = trigger.current
    node?.measureInWindow((x, y, w, h) => {
      if (trigger.current !== node || !w || !h) return
      feedback('select')
      setAnchor({ x, y, width: w, height: h })
    })
  }
  return (
    <View ref={trigger} collapsable={false}>
      <StatusButton label={t('查看代理待办清单', 'View agent todo') + ' · ' + title + ' ' + count}
        expanded={!!anchor} onPress={open}>
        <Icon size={16} strokeWidth={2} color={resolved ? c.success : c.secondary} />
        <Text numberOfLines={1} maxFontSizeMultiplier={1.35} style={[chatFrame.statusText, { color: c.text }]}>
          {compact ? count : title + ' ' + count}
        </Text>
      </StatusButton>
      {focused && anchor && (
        <AnchorPopup anchor={anchor} intent="above" cardWidth={336} estimatedHeight={320}
          onClose={() => setAnchor(undefined)}>
          {(close, maxHeight) => (
            <View style={{ maxHeight: Math.min(336, maxHeight) }}>
              <View style={styles.header}>
                <Text accessibilityRole="header" numberOfLines={1}
                  style={{ flexShrink: 1, color: c.text, fontWeight: '600', fontSize: 14 }}>
                  {t('Agent 待办', 'Agent todo')}
                </Text>
                <Text style={[styles.badge, { backgroundColor: c.soft, color: c.secondary }]}>{count}</Text>
                <MotionPress accessibilityRole="button" accessibilityLabel={t('关闭待办面板', 'Close todo panel')}
                  onPress={() => close()} style={({ pressed }) => [styles.close, { opacity: pressed ? 0.55 : 1 }]}>
                  <X size={16} color={c.secondary} />
                </MotionPress>
              </View>
              <ScrollView style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled"
                contentContainerStyle={styles.list}>
                {items.map(item => {
                  const active = item.status === 'in_progress'
                  const done = item.status === 'completed'
                  const cancelled = item.status === 'cancelled'
                  const state = active ? t('进行中', 'Now') : done ? t('已完成', 'Done')
                    : cancelled ? t('已取消', 'Skipped') : t('待处理', 'Next')
                  return (
                    <View key={item.id} style={styles.item}>
                      <View style={[styles.dot, {
                        backgroundColor: active ? c.accent : done ? c.success : cancelled ? c.border : c.muted,
                      }]} />
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={{ color: active ? c.accent : c.secondary, fontSize: 11, fontWeight: '500' }}>{state}</Text>
                        <Text style={{ color: done || cancelled ? c.muted : c.text, fontSize: 14, lineHeight: 20,
                          textDecorationLine: done || cancelled ? 'line-through' : 'none' }}>{item.content}</Text>
                        {!!item.description && <Text style={{ color: c.secondary, fontSize: 12 }}>{item.description}</Text>}
                      </View>
                    </View>
                  )
                })}
              </ScrollView>
            </View>
          )}
        </AnchorPopup>
      )}
    </View>
  )
})

// Match the desktop composer: keep the running clock and task count adjacent.
// Drop optional captions before sacrificing a touch target on small panes.
export function WorkStatus({ status, todos, planActive, onPlan }: {
  status?: RunningStatus; todos?: TodoItem[]; planActive: boolean; onPlan?: () => void
}) {
  const { c, t } = useKit()
  const { width, fontScale } = useWindowDimensions()
  const [measured, measure] = useState(0)
  const layout = workStatusLayout(measured || width, fontScale, !!status, !!todos?.length, !!onPlan)
  const planTitle = planActive ? t('规划模式', 'Plan mode') : t('执行方案', 'Plan')
  const planColor = planActive ? c.accent : c.secondary
  return (
    <View style={styles.row} onLayout={e => measure(e.nativeEvent.layout.width)}>
      {status && <PersistentStatus key={status.runId} startedAt={status.startedAt}
        stopping={status.stopping} clock={layout.clock} />}
      {!!todos?.length && <TodoIndicator items={todos} compact={!layout.showTodoTitle} />}
      {onPlan && (
        <StatusButton label={planTitle} onPress={onPlan}>
          <FileText size={16} color={planColor} />
          {layout.showPlanTitle && <Text numberOfLines={1} maxFontSizeMultiplier={1.35}
            style={[chatFrame.statusText, { color: planColor }]}>{planTitle}</Text>}
        </StatusButton>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: chatFrame.composerMargin + 2,
    gap: 8, minHeight: 48, paddingVertical: 2 },
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingHorizontal: 7, minWidth: 44, minHeight: 44 },
  selection: { position: 'absolute', top: 6, bottom: 6, left: 0, right: 0,
    borderCurve: 'continuous', borderRadius: chatFrame.composer.borderRadius },
  header: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 4, gap: 8 },
  close: { marginLeft: 'auto', width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  badge: { fontVariant: ['tabular-nums'], fontSize: 12, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 10 },
  list: { gap: 12, paddingHorizontal: 16, paddingBottom: 16 },
  item: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  dot: { width: 9, height: 9, borderRadius: 5, marginTop: 5 },
})
