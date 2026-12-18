import { type ReactNode, memo, useEffect, useMemo, useState } from 'react'
import { Animated, ScrollView, StyleSheet, View } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import {
  Check,
  CheckCircle2,
  ChevronRight,
  Circle,
  CircleDot,
  Copy,
  Eraser,
  FileText,
  ListTodo,
  Sparkles,
  Target,
} from 'lucide-react-native'
import {
  mobile,
  type Agent,
  type CompactionMarker,
  type ContextUsage,
  type GoalState,
  type Host,
  type PlanState,
  type TodoItem,
} from '../core'
import { AgentSelectorRow, ModelGroupList } from './agentModelPicker'
import { FocusablePressable as Pressable } from './gestures'
import { Button, RevealMotion, Sheet, SurfaceCard, Txt, styles, useKit, useRotation, useScalePress } from './kit'
import { Loading, join, problem } from './flow'
import { clearOptimisticRuntime, setOptimisticRuntime } from './localStability'
import { localOutboxScope } from './optimisticTimeline'
import { Reply } from './reply'
import { ThinkingOrb } from './chatLoading'
import { formatTokenCount, goalStatusInfo } from './richMediaUtils'
import { useAgentCatalog } from './useLocalStability'
export { formatTokenCount } from './richMediaUtils'

export const ContextUsageCard = memo(function ContextUsageCard({
  usage,
  compacting,
  compactionError,
  busy,
  onCompact,
  onClear,
}: {
  usage: ContextUsage
  compacting?: boolean
  compactionError?: string
  busy?: boolean
  onCompact?: () => void
  onClear?: () => void
}) {
  const { c, t } = useKit()
  const used = Math.max(0, usage.usedTokens)
  const limit = Math.max(0, usage.contextWindowTokens ?? 0)
  const ratio = limit > 0 ? Math.min(1, used / limit) : 0
  const pct = limit > 0 ? Math.round(ratio * 100) : undefined
  const barColor = ratio >= 0.85 ? c.danger : ratio >= 0.7 ? c.warning : c.accent

  return (
    <View style={{ gap: 6, paddingTop: 6, borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.border }}>
      <View style={[styles.row, { justifyContent: 'space-between' }]}>
        <Txt kind="meta">{t('上下文占用', 'Context usage')}</Txt>
        <Txt kind="meta" style={{ color: c.text, fontWeight: '600', fontVariant: ['tabular-nums'] }}>
          {limit > 0
            ? `${formatTokenCount(used)} / ${formatTokenCount(limit)} · ${pct}%`
            : `${formatTokenCount(used)} tokens`}
        </Txt>
      </View>
      {limit > 0 && (
        <View
          style={{
            height: 5,
            borderRadius: 999,
            backgroundColor: c.surface,
            overflow: 'hidden',
          }}
        >
          <View
            style={{
              height: '100%',
              width: `${Math.max(2, Math.round(ratio * 100))}%`,
              borderRadius: 999,
              backgroundColor: barColor,
            }}
          />
        </View>
      )}
      {!!usage.cacheReadTokens && (
        <Txt kind="meta" style={{ fontSize: 11.5, color: c.muted, fontVariant: ['tabular-nums'] }}>
          {t(`缓存命中 ${formatTokenCount(usage.cacheReadTokens)}`, `Cache read ${formatTokenCount(usage.cacheReadTokens)}`)}
        </Txt>
      )}
      {!!compactionError && (
        <Txt kind="meta" style={{ fontSize: 12, color: c.danger, lineHeight: 17 }}>
          {t(`上次压缩失败：${compactionError}`, `Last compaction failed: ${compactionError}`)}
        </Txt>
      )}
      {(onCompact || onClear) && (
        <View style={[styles.row, { gap: 8, paddingTop: 4 }]}>
          {onCompact && (
            <View style={{ flex: 1 }}>
              <Button
                variant="secondary"
                icon={Sparkles}
                busy={busy || compacting}
                disabled={busy || compacting}
                label={compacting ? t('正在压缩…', 'Compacting…') : t('压缩上下文', 'Compact')}
                onPress={onCompact}
              />
            </View>
          )}
          {onClear && (
            <View style={{ flex: 1 }}>
              <Button
                variant="secondary"
                icon={Eraser}
                disabled={busy || compacting}
                label={t('清空上下文', 'Clear')}
                onPress={onClear}
              />
            </View>
          )}
        </View>
      )}
    </View>
  )
})

export const CompactionDivider = memo(function CompactionDivider({ marker }: { marker: CompactionMarker }) {
  const { c, t, feedback, reduceMotion } = useKit()
  const [open, setOpen] = useState(false)
  const chevronStyle = useRotation(open, reduceMotion, '0deg', '90deg')
  const isClear = marker.kind === 'clear'
  const label = isClear
    ? t('上下文已清空', 'Context cleared')
    : marker.beforeTokens && marker.afterTokens
      ? t(
          `上下文已压缩 · ${formatTokenCount(marker.beforeTokens)} → ${formatTokenCount(marker.afterTokens)}`,
          `Context compacted · ${formatTokenCount(marker.beforeTokens)} → ${formatTokenCount(marker.afterTokens)}`,
        )
      : t('上下文已压缩', 'Context compacted')
  const expandable = !isClear && Boolean(marker.summary?.trim())
  const pillSpring = useScalePress(reduceMotion, 0.97, !expandable)

  return (
    <View style={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: 4, gap: 6 }}>
      <View style={[styles.row, { gap: 10 }]}>
        <View style={{ flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: c.border }} />
        <Animated.View style={{ transform: [{ scale: pillSpring.scale }] }}>
          <Pressable
            disabled={!expandable}
            hitSlop={expandable ? { top: 8, bottom: 8, left: 6, right: 6 } : undefined}
            accessibilityRole={expandable ? 'button' : 'text'}
            accessibilityState={expandable ? { expanded: open } : undefined}
            accessibilityLabel={label}
            onPressIn={pillSpring.onPressIn}
            onPressOut={pillSpring.onPressOut}
            onPress={() => {
              if (!expandable) return
              feedback('select')
              setOpen((v) => !v)
            }}
            style={({ pressed }) => [
              styles.row,
              {
                gap: 5,
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: 999,
                borderCurve: 'continuous',
                backgroundColor: pressed ? c.hover : c.surface,
                borderWidth: StyleSheet.hairlineWidth,
                borderColor: c.border,
              },
            ]}
          >
            {isClear ? (
              <Eraser size={12} strokeWidth={1.85} color={c.muted} />
            ) : (
              <Sparkles size={12} strokeWidth={1.85} color={c.indigo} />
            )}
            <Txt kind="meta" style={{ fontSize: 11.5, color: c.secondary, fontVariant: ['tabular-nums'] }}>
              {label}
            </Txt>
            {expandable && (
              <Animated.View style={chevronStyle}>
                <ChevronRight size={12} strokeWidth={2} color={c.muted} />
              </Animated.View>
            )}
          </Pressable>
        </Animated.View>
        <View style={{ flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: c.border }} />
      </View>
      {open && !!marker.summary && (
        <RevealMotion animate reduce={reduceMotion} offset={-4} duration={135}>
          <SurfaceCard style={{ padding: 12, borderRadius: 12 }}>
            <Txt kind="meta" selectable style={{ color: c.secondary, lineHeight: 19 }}>
              {marker.summary}
            </Txt>
          </SurfaceCard>
        </RevealMotion>
      )}
    </View>
  )
})

const ProgressStripPill = memo(function ProgressStripPill({
  label,
  borderColor,
  maxWidth,
  onPress,
  children,
}: {
  label: string
  borderColor: string
  maxWidth?: number
  onPress: () => void
  children: ReactNode
}) {
  const { c, reduceMotion } = useKit()
  const springPress = useScalePress(reduceMotion, 0.97)
  return (
    <Animated.View style={{ transform: [{ scale: springPress.scale }] }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        hitSlop={{ top: 7, bottom: 7, left: 3, right: 3 }}
        onPressIn={springPress.onPressIn}
        onPressOut={springPress.onPressOut}
        onPress={onPress}
        style={({ pressed }) => [
          styles.row,
          {
            gap: 6,
            minHeight: 30,
            paddingHorizontal: 11,
            paddingVertical: 5,
            borderRadius: 999,
            borderCurve: 'continuous',
            backgroundColor: pressed ? c.hover : c.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor,
            maxWidth,
          },
        ]}
      >
        {children}
      </Pressable>
    </Animated.View>
  )
})

const PlanCopyButton = memo(function PlanCopyButton({ planText }: { planText: string }) {
  const { t, feedback, notice } = useKit()
  const [copiedPlan, setCopiedPlan] = useState(false)
  useEffect(() => {
    if (!copiedPlan) return
    const timer = setTimeout(() => setCopiedPlan(false), 1600)
    return () => clearTimeout(timer)
  }, [copiedPlan])
  return (
    <Button
      variant="secondary"
      icon={copiedPlan ? Check : Copy}
      label={copiedPlan ? t('已复制方案', 'Copied plan') : t('复制方案', 'Copy plan')}
      onPress={() => {
        Clipboard.setStringAsync(planText)
          .then(() => {
            setCopiedPlan(true)
            feedback('confirm')
            notice(t('已复制执行方案', 'Plan copied'))
          })
          .catch(() => notice(t('复制失败', 'Could not copy')))
      }}
    />
  )
})

export const WorkProgressStrip = memo(function WorkProgressStrip({
  todos,
  plan,
  goal,
}: {
  todos?: TodoItem[]
  plan?: PlanState
  goal?: GoalState
}) {
  const { c, t, feedback } = useKit()
  const [sheet, setSheet] = useState<'todos' | 'plan' | 'goal' | null>(null)
  const hasIncompleteTodos = Boolean(
    todos?.some((x) => x.status !== 'completed' && x.status !== 'cancelled'),
  )
  const hasPlan = Boolean(plan?.plan?.trim())
  const hasGoal = Boolean(goal && (goal.objective?.trim() || goal.criteria.length > 0))
  const showStrip = hasIncompleteTodos || hasPlan || hasGoal
  if (!showStrip && !sheet) return null

  const todoDone = todos?.filter((x) => x.status === 'completed').length ?? 0
  const todoTotal = todos?.length ?? 0
  const activeTodo = todos?.find((x) => x.status === 'in_progress')
  const goalDone = goal?.criteria.filter((x) => x.verified).length ?? 0
  const goalTotal = goal?.criteria.length ?? 0
  const goalMeta = goal ? goalStatusInfo(goal.status, t) : undefined
  const goalColor =
    goalMeta?.tone === 'success'
      ? c.success
      : goalMeta?.tone === 'danger'
        ? c.danger
        : goalMeta?.tone === 'warning'
          ? c.warning
          : goalMeta?.tone === 'muted'
            ? c.muted
            : c.accent

  return (
    <>
      {showStrip && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            paddingHorizontal: 12,
            paddingTop: 4,
            paddingBottom: 2,
            gap: 8,
          }}
        >
          {hasIncompleteTodos && (
            <ProgressStripPill
              label={t('查看代理待办清单', 'View agent checklist')}
              borderColor={activeTodo ? c.softLine : c.border}
              maxWidth={260}
              onPress={() => {
                feedback('select')
                setSheet('todos')
              }}
            >
              {activeTodo ? (
                <ThinkingOrb size={13} color={c.accent} />
              ) : (
                <ListTodo size={13} strokeWidth={1.85} color={c.secondary} />
              )}
              <Txt
                kind="meta"
                numberOfLines={1}
                style={{
                  fontSize: 12.5,
                  fontWeight: '500',
                  color: c.text,
                  flexShrink: 1,
                  fontVariant: ['tabular-nums'],
                }}
              >
                {activeTodo
                  ? `${todoDone}/${todoTotal} · ${activeTodo.content}`
                  : t(`待办 ${todoDone}/${todoTotal}`, `Tasks ${todoDone}/${todoTotal}`)}
              </Txt>
              <ChevronRight size={13} strokeWidth={1.8} color={c.muted} />
            </ProgressStripPill>
          )}
          {hasGoal && goal && (
            <ProgressStripPill
              label={t('查看目标验收进度', 'View goal criteria')}
              borderColor={goalMeta?.tone === 'success' || goalMeta?.tone === 'danger' ? goalColor : c.border}
              maxWidth={240}
              onPress={() => {
                feedback('select')
                setSheet('goal')
              }}
            >
              <Target size={13} strokeWidth={1.85} color={goalColor} />
              <Txt
                kind="meta"
                numberOfLines={1}
                style={{
                  fontSize: 12.5,
                  fontWeight: '500',
                  color: c.text,
                  flexShrink: 1,
                  fontVariant: ['tabular-nums'],
                }}
              >
                {goalTotal > 0
                  ? t(`目标 ${goalDone}/${goalTotal}`, `Goal ${goalDone}/${goalTotal}`)
                  : goal.objective || t('目标进度', 'Goal')}
              </Txt>
              <ChevronRight size={13} strokeWidth={1.8} color={c.muted} />
            </ProgressStripPill>
          )}
          {hasPlan && plan && (
            <ProgressStripPill
              label={t('查看执行方案', 'View plan')}
              borderColor={c.border}
              onPress={() => {
                feedback('select')
                setSheet('plan')
              }}
            >
              <FileText size={13} strokeWidth={1.85} color={c.secondary} />
              <Txt kind="meta" style={{ fontSize: 12.5, fontWeight: '500', color: c.text }}>
                {t('执行方案', 'Plan')}
              </Txt>
              <ChevronRight size={13} strokeWidth={1.8} color={c.muted} />
            </ProgressStripPill>
          )}
        </ScrollView>
      )}

      {sheet === 'todos' && todos && (
        <Sheet
          title={t(`代理待办 (${todoDone}/${todoTotal})`, `Checklist (${todoDone}/${todoTotal})`)}
          close={() => setSheet(null)}
        >
          <View style={[styles.pad, { gap: 10 }]}>
            {todos.map((item) => {
              const done = item.status === 'completed'
              const active = item.status === 'in_progress'
              return (
                <View
                  key={item.id}
                  style={[
                    styles.row,
                    {
                      alignItems: 'flex-start',
                      gap: 10,
                      padding: 12,
                      borderRadius: 12,
                      borderCurve: 'continuous',
                      backgroundColor: active ? c.soft : c.surface,
                      borderWidth: StyleSheet.hairlineWidth,
                      borderColor: active ? c.softLine : c.border,
                    },
                  ]}
                >
                  <View style={{ paddingTop: 2 }}>
                    {done ? (
                      <CheckCircle2 size={16} strokeWidth={2} color={c.success} />
                    ) : active ? (
                      <CircleDot size={16} strokeWidth={2} color={c.accent} />
                    ) : (
                      <Circle size={16} strokeWidth={1.75} color={c.muted} />
                    )}
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Txt
                      style={{
                        fontSize: 14.5,
                        lineHeight: 20,
                        fontWeight: active ? '600' : '400',
                        color: done ? c.muted : c.text,
                        textDecorationLine: done || item.status === 'cancelled' ? 'line-through' : 'none',
                      }}
                    >
                      {item.content}
                    </Txt>
                    {!!item.description && (
                      <Txt kind="meta" style={{ color: c.secondary }}>
                        {item.description}
                      </Txt>
                    )}
                  </View>
                </View>
              )
            })}
          </View>
        </Sheet>
      )}

      {sheet === 'goal' && goal && (
        <Sheet title={t('目标与验收标准', 'Goal & criteria')} close={() => setSheet(null)}>
          <View style={[styles.pad, { gap: 12 }]}>
            {!!goal.objective && (
              <SurfaceCard style={{ padding: 14, gap: 4 }}>
                <Txt kind="meta">{t('目标', 'Objective')}</Txt>
                <Txt kind="label" selectable style={{ lineHeight: 21 }}>
                  {goal.objective}
                </Txt>
                {(goalMeta?.label || goal.progressSummary || goal.statusReason) && (
                  <Txt kind="meta" style={{ paddingTop: 4, color: goalMeta?.tone === 'danger' ? c.danger : c.muted }}>
                    {join(goalMeta?.label, goal.progressSummary, goal.statusReason)}
                  </Txt>
                )}
              </SurfaceCard>
            )}
            {goal.criteria.map((cr) => (
              <View
                key={cr.id}
                style={[
                  styles.row,
                  {
                    alignItems: 'flex-start',
                    gap: 10,
                    padding: 12,
                    borderRadius: 12,
                    borderCurve: 'continuous',
                    backgroundColor: c.surface,
                    borderWidth: StyleSheet.hairlineWidth,
                    borderColor: cr.verified ? c.success : c.border,
                  },
                ]}
              >
                <View style={{ paddingTop: 2 }}>
                  {cr.verified ? (
                    <CheckCircle2 size={16} strokeWidth={2} color={c.success} />
                  ) : (
                    <Circle size={16} strokeWidth={1.75} color={c.muted} />
                  )}
                </View>
                <View style={{ flex: 1, gap: 4 }}>
                  <Txt style={{ fontSize: 14.5, lineHeight: 20, color: c.text }} selectable>
                    {cr.text}
                  </Txt>
                  {!!cr.evidence && (
                    <Txt kind="meta" selectable style={{ color: c.secondary }}>
                      {cr.evidence}
                    </Txt>
                  )}
                </View>
              </View>
            ))}
          </View>
        </Sheet>
      )}

      {sheet === 'plan' && plan?.plan && (
        <Sheet title={plan.title || t('执行方案', 'Execution plan')} close={() => setSheet(null)}>
          <View style={[styles.pad, { gap: 12 }]}>
            <View style={[styles.row, { justifyContent: 'flex-end' }]}>
              <PlanCopyButton planText={plan.plan} />
            </View>
            <Reply body={plan.plan} />
          </View>
        </Sheet>
      )}
    </>
  )
})

const REASONING_LEVELS: { id: string; zh: string; en: string }[] = [
  { id: '', zh: '默认', en: 'Default' },
  { id: 'low', zh: '低', en: 'Low' },
  { id: 'medium', zh: '中', en: 'Medium' },
  { id: 'high', zh: '高', en: 'High' },
  { id: 'xhigh', zh: '极高', en: 'XHigh' },
]

export function RuntimePickerSheet({
  host: h,
  conversationId,
  projectId,
  currentAgentId,
  currentAgentName,
  currentModel,
  currentReasoning,
  runtimeLocked,
  running,
  close,
}: {
  host: Host
  conversationId: string
  projectId?: string
  currentAgentId?: string
  currentAgentName?: string
  currentModel?: string
  currentReasoning?: string
  runtimeLocked?: boolean
  running?: boolean
  close: () => void
}) {
  const { c, t, feedback, notice } = useKit()
  const list = useAgentCatalog(h, projectId)
  const [selectedAgentId, setSelectedAgentId] = useState<string | undefined>(currentAgentId)
  const [selectedModel, setSelectedModel] = useState<Agent['models'][number] | undefined>(undefined)
  const [reasoning, setReasoning] = useState<string>(currentReasoning || '')

  const resolvedAgent = useMemo(() => {
    const all = list.data || []
    if (selectedAgentId) {
      const hit = all.find((a) => a.id === selectedAgentId)
      if (hit) return hit
    }
    if (currentAgentName) {
      const byName = all.find((a) => a.name.toLowerCase() === currentAgentName.toLowerCase())
      if (byName) return byName
    }
    return all.find((a) => !a.unavailable) || all[0]
  }, [list.data, selectedAgentId, currentAgentName])

  useEffect(() => {
    if (!resolvedAgent) return
    if (!selectedAgentId) setSelectedAgentId(resolvedAgent.id)
    if (!selectedModel && currentModel) {
      const hit = resolvedAgent.models.find((m) => m.id === currentModel || m.name === currentModel)
      if (hit) setSelectedModel(hit)
    }
  }, [resolvedAgent, selectedAgentId, selectedModel, currentModel])

  const effectiveModel = selectedModel || resolvedAgent?.models.find((m) => m.id === currentModel) || resolvedAgent?.models[0]
  const isExternal = Boolean(resolvedAgent && resolvedAgent.id !== 'builtin' && resolvedAgent.id !== 'chat')

  const apply = () => {
    if (running || !resolvedAgent || resolvedAgent.unavailable || !mobile.setRuntime) return
    const nextReasoning = isExternal && reasoning ? reasoning : undefined
    const runtimeScope = localOutboxScope(h.key, h.environmentId, conversationId)
    setOptimisticRuntime(runtimeScope, {
      agentId: resolvedAgent.id,
      agentName: resolvedAgent.name,
      model: effectiveModel?.id,
      reasoningEffort: nextReasoning,
      appliedAt: Date.now(),
    })
    feedback('confirm')
    close()
    void mobile
      .setRuntime(h.key, conversationId, {
        agentId: resolvedAgent.id,
        model: effectiveModel?.id,
        providerId: effectiveModel?.providerId,
        reasoning: nextReasoning,
      })
      .catch((err) => {
        clearOptimisticRuntime(runtimeScope)
        notice(problem(err, t))
      })
  }

  return (
    <Sheet title={t('切换代理与模型', 'Switch agent & model')} close={close} tall>
      {running && (
        <Txt kind="meta" style={{ color: c.warning, paddingHorizontal: 20, paddingTop: 10 }}>
          {t(
            '当前对话正在生成回复，请等待完成或停止后再切换代理与模型。',
            'Wait for the active turn to finish or stop it before switching agent or model.',
          )}
        </Txt>
      )}
      {!running && runtimeLocked && (
        <Txt kind="meta" style={{ color: c.muted, paddingHorizontal: 20, paddingTop: 10 }}>
          {t(
            '此对话已绑定当前代理，可调整模型或思考强度；如需更换代理请新建对话。',
            'This conversation is bound to its current agent. You can switch model or reasoning effort, or start a new thread to change agents.',
          )}
        </Txt>
      )}
      <Loading state={list} />
      {!!list.data?.length && (
        <AgentSelectorRow
          agents={list.data}
          selectedId={resolvedAgent?.id}
          disabledAll={running}
          lockedOther={runtimeLocked}
          onSelect={(a) => {
            setSelectedAgentId(a.id)
            setSelectedModel(a.models[0])
          }}
        />
      )}
      {isExternal && (
        <View style={{ paddingTop: 10 }}>
          <Txt
            kind="meta"
            style={{ fontSize: 12.5, fontWeight: '600', color: c.secondary, paddingHorizontal: 20, paddingBottom: 8 }}
          >
            {t('思考强度', 'Reasoning effort')}
          </Txt>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 4, gap: 8 }}
          >
            {REASONING_LEVELS.map((lvl) => {
              const active = reasoning === lvl.id
              const text = t(lvl.zh, lvl.en)
              return (
                <Pressable
                  key={lvl.id || 'default'}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  hitSlop={{ top: 5, bottom: 5, left: 2, right: 2 }}
                  disabled={running}
                  onPress={() => {
                    feedback('select')
                    setReasoning(lvl.id)
                  }}
                  style={({ pressed }) => [
                    styles.centered,
                    {
                      minHeight: 34,
                      paddingHorizontal: 13,
                      paddingVertical: 6,
                      borderRadius: 999,
                      borderCurve: 'continuous',
                      backgroundColor: active ? c.soft : pressed ? c.hover : c.surface,
                      borderWidth: 1,
                      borderColor: active ? c.softLine : c.border,
                      transform: pressed ? [{ scale: 0.97 }] : undefined,
                    },
                  ]}
                >
                  <Txt
                    kind="meta"
                    accessible={false}
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                    style={{ fontSize: 13, fontWeight: '600', height: 0, opacity: 0 }}
                  >
                    {text}
                  </Txt>
                  <Txt
                    kind="meta"
                    style={{
                      fontSize: 13,
                      color: active ? c.accent : c.text,
                      fontWeight: active ? '600' : '500',
                    }}
                  >
                    {text}
                  </Txt>
                </Pressable>
              )
            })}
          </ScrollView>
        </View>
      )}
      {resolvedAgent && resolvedAgent.models.length > 0 && (
        <ModelGroupList
          models={resolvedAgent.models}
          selected={effectiveModel}
          agentName={resolvedAgent.name}
          onSelect={(m) => setSelectedModel(m)}
        />
      )}
      <View style={styles.pad}>
        <Button
          label={t('应用设置', 'Apply changes')}
          disabled={running || !resolvedAgent || !!resolvedAgent.unavailable || list.busy}
          onPress={apply}
        />
      </View>
    </Sheet>
  )
}
