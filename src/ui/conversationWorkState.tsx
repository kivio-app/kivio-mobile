import { corners } from './corners'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { usePrompt } from './prompts'
import { Keyboard, Animated, ScrollView, StyleSheet, TextInput, View } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import {
  Archive,
  ArchiveRestore,
  ArrowUpRight,
  Check,
  ChevronRight,
  Copy,
  Eraser,
  GitBranch,
  Pencil,
  Pin,
  PinOff,
  Play,
  Send,
  Sparkles,
  Square,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react-native'
import {
  mobile,
  type Agent,
  type CompactionMarker,
  type ContextUsage,
  type Host,
  type PlanState,
  type Subagent,
  type TodoItem,
} from '../core'
import { formatNativeSubagentStatus, isDelegationLive } from './delegationUi'
import { formatSubagentStatus, normalizeSubagentStatus } from './subagentNotice'
import { findRemoteModel, remoteChoiceKey, type RemoteModel } from '../core/modelEffort'
import { effortInk } from './desktopPalette'
import { routesOf } from '../core/devices'
import { AnchorPopup } from './phoneMotion'
import { WorkStatus, type RunningStatus } from './workStatus'
import type { AnchorRect } from './popupPlacement'
import { EffortSlider, RunningEffort } from './effortSlider'
import { effortPicker, effortStops, effortTitle } from './phoneSelection'
import { compactSearch } from './popupPlacement'
import { AgentHeading, AgentList, CatalogPanel, ModelGroupList, type CatalogPane } from './agentModelPicker'
import { PersistentToggle } from './persistent'
import type { LinkEffort } from './persistentMode'
import { agentTap } from './agentChoice'
import { FocusablePressable as Pressable } from './gestures'
import {
  Button,
  RevealMotion,
  Row,
  Sheet,
  SurfaceCard,
  Txt,
  styles,
  useKit,
  useRotation,
  useScalePress,
} from './kit'
import { Loading, join, problem } from './flow'
import { chooseRuntime } from './localStability'
import { localOutboxScope } from './optimisticTimeline'
import { Reply } from './reply'
import { ThinkingOrb } from './chatLoading'
import { formatTokenCount } from './richMediaUtils'
import { useAgentCatalog } from './useLocalStability'
export { formatTokenCount } from './richMediaUtils'

export const ContextUsageCard = memo(function ContextUsageCard({ usage }: { usage: ContextUsage }) {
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
            borderRadius: corners.pill,
            backgroundColor: c.surface,
            overflow: 'hidden',
          }}
        >
          <View
            style={{
              height: '100%',
              width: `${Math.max(2, Math.round(ratio * 100))}%`,
              borderRadius: corners.pill,
              backgroundColor: barColor,
            }}
          />
        </View>
      )}
      {!!usage.cacheReadTokens && (
        <Txt kind="meta" style={{ fontSize: 11.5, color: c.muted, fontVariant: ['tabular-nums'] }}>
          {t(
            `缓存命中 ${formatTokenCount(usage.cacheReadTokens)}`,
            `Cache read ${formatTokenCount(usage.cacheReadTokens)}`,
          )}
        </Txt>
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
        <Animated.View style={{ maxWidth: '78%', transform: [{ scale: pillSpring.scale }] }}>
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
                maxWidth: '100%',
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: corners.pill,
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
            <Txt
              kind="meta"
              numberOfLines={1}
              ellipsizeMode="tail"
              style={{ fontSize: 11.5, color: c.secondary, fontVariant: ['tabular-nums'], flexShrink: 1, minWidth: 0 }}
            >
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
          <SurfaceCard style={{ padding: 12, borderRadius: corners.field }}>
            <Txt kind="meta" selectable style={{ color: c.secondary, lineHeight: 19 }}>
              {marker.summary}
            </Txt>
          </SurfaceCard>
        </RevealMotion>
      )}
    </View>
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
  status,
  hostKey,
  conversationId,
  writable = false,
  online = false,
  todos,
  plan,
  running = false,
}: {
  status?: RunningStatus
  hostKey?: string
  conversationId?: string
  writable?: boolean
  online?: boolean
  todos?: TodoItem[]
  plan?: PlanState
  running?: boolean
}) {
  const { c, t, feedback, notice } = useKit()
  const [planOpen, setPlanOpen] = useState(false)
  const [controlBusy, setControlBusy] = useState(false)
  const canMutate = Boolean(hostKey && conversationId && writable && online && !controlBusy)
  const hasPlan = Boolean(plan?.plan?.trim() || plan?.mode === 'plan')
  if (!status && !todos?.length && !hasPlan && !planOpen) return null

  return (
    <>
      <WorkStatus
        status={status}
        todos={todos}
        planActive={plan?.mode === 'plan'}
        onPlan={hasPlan ? () => {
          feedback('select')
          setPlanOpen(true)
        } : undefined}
      />
      {planOpen && plan && (
        <Sheet title={plan.title || t('执行方案', 'Execution plan')} close={() => setPlanOpen(false)}>
          <View style={[styles.pad, { gap: 12 }]}>
            <View style={[styles.row, { justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }]}>
              {canMutate && !running && !!mobile.setPlanMode && (
                <Button
                  variant="secondary"
                  disabled={controlBusy}
                  label={plan.mode === 'plan' ? t('切回执行模式', 'Switch to Act mode') : t('切到规划模式', 'Switch to Plan mode')}
                  onPress={() => {
                    if (!hostKey || !conversationId || !mobile.setPlanMode) return
                    const nextMode = plan.mode === 'plan' ? 'act' : 'plan'
                    setControlBusy(true)
                    feedback('confirm')
                    void mobile
                      .setPlanMode(hostKey, conversationId, nextMode)
                      .then(() => notice(nextMode === 'plan' ? t('已开启规划模式', 'Plan mode enabled') : t('已切换为执行模式', 'Act mode enabled')))
                      .catch((err) => notice(problem(err, t)))
                      .finally(() => setControlBusy(false))
                  }}
                />
              )}
              {!!plan.plan && <PlanCopyButton planText={plan.plan} />}
            </View>
            {canMutate && !running && !!plan.plan?.trim() && !!mobile.executePlan && (
              <Button
                variant="primary"
                icon={Play}
                disabled={controlBusy}
                label={t('批准并开始执行方案', 'Approve & execute plan')}
                onPress={() => {
                  if (!hostKey || !conversationId || !mobile.executePlan) return
                  setControlBusy(true)
                  feedback('confirm')
                  void mobile
                    .executePlan(hostKey, conversationId)
                    .then(() => {
                      notice(t('已批准并开始执行方案', 'Plan approved and executing'))
                      setPlanOpen(false)
                    })
                    .catch((err) => notice(problem(err, t)))
                    .finally(() => setControlBusy(false))
                }}
              />
            )}
            {plan.plan ? (
              <Reply body={plan.plan} />
            ) : (
              <Txt kind="meta" style={{ color: c.muted }}>
                {t('当前处于规划模式，发送需求后代理将在此生成执行方案供你审批。', 'Plan mode is active. Send your request and the agent will draft an execution plan here for approval.')}
              </Txt>
            )}
          </View>
        </Sheet>
      )}
    </>
  )
})

type RuntimePickerProps = {
  host: Host
  effort: LinkEffort
  conversationId: string
  projectId?: string
  currentAgentId?: string
  currentAgentName?: string
  currentModel?: string
  currentProviderId?: string
  runtimeLocked?: boolean
  close: () => void
  anchor?: AnchorRect
  effortOnly?: boolean
  initialAgents?: boolean
  onDraft?: (agent: Agent, model: RemoteModel | undefined, effort: string) => void
}

export function RuntimePickerSheet(props: RuntimePickerProps) {
  // The live turn already has a value. Reading it needs no model catalog
  // or provider lookup, even when the desktop is refreshing its models.
  if (props.effort.running && props.effortOnly && props.anchor) {
    return (
      <AnchorPopup anchor={props.anchor} intent="picker" cardWidth={344} estimatedHeight={94} onClose={props.close}>
        {() => <RunningEffort effort={props.effort} />}
      </AnchorPopup>
    )
  }
  return <RuntimeCatalog {...props} />
}

function RuntimeCatalog({
  host: h,
  effort,
  conversationId,
  projectId,
  currentAgentId,
  currentAgentName,
  currentModel,
  currentProviderId,
  runtimeLocked,
  close,
  anchor,
  effortOnly = false,
  initialAgents = false,
  onDraft,
}: RuntimePickerProps) {
  const { reasoning: currentReasoning, picker: persistent, running } = effort
  const { c, t, zh, dark, feedback, notice } = useKit()
  const list = useAgentCatalog(h, projectId)
  const [agentId, pickAgent] = useState<string>()
  const [showAgents, browse] = useState(initialAgents)
  const [field, focusField] = useState<'agents' | 'models'>(initialAgents ? 'agents' : 'models')
  const chosen = useRef(false)
  const [snapshot, setSnapshot] = useState<{ key: string; levels?: string[] }>()
  const [retry, reload] = useState(0)
  const cache = useMemo(() => new Map<string, string[]>(), [h.key, h.environmentId, h.status])
  const catalog = list.data ?? []
  const original = currentAgentId
    ? catalog.find((a) => a.id === currentAgentId)
    : catalog.find((a) => a.name.toLowerCase() === currentAgentName?.toLowerCase())
  const resolvedAgent =
    agentId && !runtimeLocked
      ? catalog.find((a) => a.id === agentId)
      : (original ?? (!currentAgentId && !runtimeLocked ? catalog.find((a) => !a.unavailable) : undefined))
  const isExternal = resolvedAgent && !['builtin', 'chat'].includes(resolvedAgent.id)
  const models = resolvedAgent?.models ?? []
  const originalModel =
    original &&
    findRemoteModel(
      original.models,
      currentModel,
      ['chat', 'builtin'].includes(original.id) ? currentProviderId : undefined,
    )
  const selected = original === resolvedAgent ? originalModel : undefined
  const scope = remoteChoiceKey(resolvedAgent?.id, selected)
  const selectedEffort = original === resolvedAgent ? (currentReasoning ?? '') : ''
  const online = h.status === 'online'
  const readOnly = !!running || !h.writable || !online
  const id = selected?.id
  const providerId = selected?.providerId
  const activeKey =
    !running && !isExternal && id && online && !resolvedAgent?.unavailable
      ? JSON.stringify([h.key, h.environmentId, scope, retry])
      : undefined
  useEffect(() => {
    if (!activeKey || !id || !mobile.modelEffort) return
    const cached = cache.get(activeKey)
    if (cached) {
      setSnapshot({ key: activeKey, levels: cached })
      return
    }
    let live = true
    const done = (levels?: string[]) => {
      if (!live) return
      if (levels) cache.set(activeKey, levels)
      setSnapshot({ key: activeKey, levels })
    }
    // A slow or legacy host must never prevent picking a model or restore a stale scale.
    const timeout = setTimeout(() => done(), 3400)
    void mobile
      .modelEffort(h.key, id, providerId)
      .then(done, () => done())
      .finally(() => clearTimeout(timeout))
    return () => {
      live = false
      clearTimeout(timeout)
    }
  }, [h.key, activeKey, id, providerId, cache])
  const pending = !!(activeKey && mobile.modelEffort && snapshot?.key !== activeKey)
  const levels = isExternal
    ? (selected?.effortLevels ?? [])
    : activeKey && snapshot?.key === activeKey
      ? snapshot.levels
      : undefined
  const stale = !!selectedEffort && !levels?.includes(selectedEffort)
  const missing = !resolvedAgent || !selected
  const missingAgent = !!currentAgentId && !original && !agentId && !!catalog.length
  const loadingAgent = missingAgent && list.revalidating
  const retryAgent = missingAgent && !loadingAgent && online
  const agentStatus = loadingAgent
    ? t('正在读取当前代理…', 'Loading current agent…')
    : t('当前代理不可用，点此重试', 'Current agent unavailable. Tap to retry.')
  function commit(dismiss: () => void, next: Agent, model: RemoteModel | undefined, effort: string) {
    if (
      readOnly ||
      chosen.current ||
      next.unavailable ||
      !(onDraft || mobile.setRuntime) ||
      !catalog.includes(next)
    )
      return
    if (runtimeLocked && next !== original) return
    if (model && !next.models.includes(model)) return
    if (onDraft) {
      chosen.current = true
      onDraft(next, model, effort)
      dismiss()
      return
    }
    if (next === original && model === originalModel && (currentReasoning ?? '') === effort) {
      dismiss()
      return
    }
    chosen.current = true
    const runtimeScope = localOutboxScope(h.key, h.environmentId, conversationId)
    const patch = {
      agentId: next.id,
      agentName: next.name,
      model: model?.id,
      providerId: model?.providerId,
      reasoningEffort: effort || undefined,
      appliedAt: Date.now(),
    }
    // Select the exact tapped model and provider. A new model starts at its
    // own default. Never transfer an effort that only the old model supported.
    void chooseRuntime(
      runtimeScope,
      patch,
      async () => {
        const current = routesOf(mobile.snapshot()).find((x) => x.key === h.key)
        if (
          !current ||
          current.environmentId !== h.environmentId ||
          !current.writable ||
          current.status !== 'online' ||
          !mobile.setRuntime
        )
          throw Error('STALE')
        await mobile.setRuntime(h.key, conversationId, {
          agentId: next.id,
          model: model?.id,
          providerId: model?.providerId,
          reasoning: effort,
        })
      },
      (error) => notice(problem(error, t)),
    )
    dismiss()
  }
  const message = !online
    ? t('电脑离线', 'Computer offline')
    : !h.writable
      ? t('只读连接', 'Read-only connection')
      : missingAgent
        ? agentStatus
        : missing
          ? t('请选择模型', 'Choose a model')
          : pending
            ? t('读取强度选项…', 'Loading effort…')
            : stale
              ? t('恢复默认强度', 'Reset effort')
              : activeKey && !levels
                ? t('重试读取强度', 'Retry loading effort')
                : t('使用模型默认设置', 'Model default')
  const reset = stale && !pending && !!selected
  const canRetry = !!activeKey && !pending && !levels && !stale
  const footer = (dismiss: () => void) => {
    if (running) return <RunningEffort effort={effort} />
    const mode = !readOnly && resolvedAgent?.id === 'builtin' ? persistent : undefined
    if (!catalog.length || (!effortOnly && (!selected || (!mode && !pending && !stale && !levels?.length && !canRetry))))
      return null
    const setLevel = (value: string) => {
      if (!resolvedAgent || !selected || pending || (value && !levels?.includes(value))) return
      commit(dismiss, resolvedAgent, selected, value)
    }
    const values = resolvedAgent?.id === 'builtin' ? levels?.filter(value => value.toLowerCase() !== 'persistent') : levels
    // The built-in host resolves an unset or obsolete preference to High,
    // or the last supported strength. Opening a picker must not issue a write.
    const fallback = !isExternal && values?.length
      ? (values.includes('high') ? 'high' : values.at(-1))
      : undefined
    const { rows } = effortPicker({ values: values ?? [], selected: selectedEffort, default: fallback }, setLevel, zh)
    const stops = effortStops(rows)
    return (
      <View
        style={{
          paddingHorizontal: 16,
          borderTopWidth: effortOnly || stops.length ? 0 : StyleSheet.hairlineWidth,
          borderTopColor: c.border,
          paddingVertical: 6,
          gap: 8,
        }}
      >
        {stops.length > 0 && !readOnly ? (
          <EffortSlider
            key={scope}
            model={selected?.name || ''}
            steps={stops}
            persistent={mode}
            reset={rows[rows.length - 1]}
            compact
          />
        ) : (
          <View style={styles.row}>
            <Pressable
              style={[
                styles.row,
                {
                  flex: 1,
                  minHeight: 64,
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: c.glassBorder,
                  gap: 8,
                },
              ]}
              disabled={!retryAgent && (readOnly || !(canRetry || reset))}
              accessibilityRole={retryAgent || canRetry || reset ? 'button' : 'text'}
              onPress={() => (retryAgent ? list.reload() : reset ? setLevel('') : reload((n) => n + 1))}
            >
              <Txt
                kind="label"
                numberOfLines={1}
                style={{ maxWidth: '40%', color: effortInk(selectedEffort || 'default', c, dark) }}
              >
                {effortTitle(selectedEffort || 'default')}
              </Txt>
              <Txt
                kind="meta"
                style={{
                  flex: 1,
                  textAlign: 'right',
                  color: retryAgent || (!readOnly && (reset || canRetry)) ? c.accent : c.muted,
                }}
              >
                {message}
              </Txt>
            </Pressable>
            {mode && <PersistentToggle picker={mode} />}
          </View>
        )}
      </View>
    )
  }
  const browsing = !effortOnly && (showAgents || (!!catalog.length && !resolvedAgent))
  const toggleAgents = () => {
    Keyboard.dismiss()
    browse(!browsing)
  }
  const chooseAgent = (a: Agent, dismiss: () => void) => {
    Keyboard.dismiss()
    switch (agentTap(a, original?.id, !!runtimeLocked, readOnly)) {
      case 'disabled':
        return
      case 'default':
        return commit(dismiss, a, undefined, '')
      case 'single':
        return commit(dismiss, a, a.models[0], '')
      case 'current':
      case 'models':
        pickAgent(a.id)
        browse(false)
    }
  }
  const heading = (dismiss: () => void) => (
    <AgentHeading
      current={resolvedAgent}
      list={browsing}
      locked={!!runtimeLocked || readOnly || catalog.length < 2}
      pending={!!agentId && original !== resolvedAgent}
      toggle={browsing && !resolvedAgent ? dismiss : toggleAgents}
    />
  )
  const choices = (
    dismiss: () => void,
    searching = false,
    contained = false,
    side = false,
    pane?: CatalogPane,
  ) => (
    <>
      {!searching && running && !effortOnly && (
        <Txt kind="meta" style={{ color: c.warning, paddingHorizontal: 20, paddingTop: 10 }}>
          {t('回复结束后可以切换模型', 'Model switching is available after this reply.')}
        </Txt>
      )}
      <Loading state={list} />
      {!effortOnly && missingAgent && online && (
        <Pressable
          accessibilityRole={retryAgent ? 'button' : 'text'}
          disabled={!retryAgent}
          onPress={list.reload}
          style={{ paddingHorizontal: 20, paddingVertical: 10 }}
        >
          <Txt kind="meta" style={{ color: retryAgent ? c.accent : c.muted }}>{agentStatus}</Txt>
        </Pressable>
      )}
      {!list.busy && !list.failure && !catalog.length && (
        <Txt kind="meta" style={{ padding: 20, color: c.muted }}>
          {online
            ? t('这台电脑还没有可用模型', 'No models available on this computer')
            : t('电脑离线', 'Computer offline')}
        </Txt>
      )}
      {!effortOnly && !!catalog.length && (
        <CatalogPanel key={browsing ? 'agents' : resolvedAgent?.id} up={!browsing}>
          {!searching && (!pane || (!browsing && !models.length)) && heading(dismiss)}
          {browsing ? (
            <AgentList
              agents={catalog}
              originalId={original?.id}
              disabled={readOnly}
              locked={!!runtimeLocked}
              pane={pane}
              side={side}
              contained={contained}
              onSelect={(a) => chooseAgent(a, dismiss)}
            />
          ) : resolvedAgent && models.length > 0 ? (
            <ModelGroupList
              models={models}
              selected={selected}
              pane={pane}
              side={side}
              contained={contained}
              agentName={resolvedAgent.name}
              disabled={readOnly || !!resolvedAgent.unavailable}
              onSelect={(model) =>
                commit(dismiss, resolvedAgent, model, model === selected ? selectedEffort : '')
              }
            />
          ) : resolvedAgent ? (
            <Pressable
              accessibilityRole="button"
              disabled={readOnly || !!resolvedAgent.unavailable}
              onPress={() => commit(dismiss, resolvedAgent, undefined, '')}
              style={({ pressed }) => [
                styles.row,
                { paddingHorizontal: 20, paddingVertical: 15, backgroundColor: pressed ? c.hover : undefined },
              ]}
            >
              <Txt style={{ color: resolvedAgent.unavailable ? c.danger : c.text }}>
                {resolvedAgent.unavailable
                  ? t('此 Agent 暂不可用', 'Agent unavailable')
                  : t('使用电脑默认模型', 'Use computer default')}
              </Txt>
            </Pressable>
          ) : null}
        </CatalogPanel>
      )}
    </>
  )
  if (anchor)
    return (
      <AnchorPopup
        anchor={anchor}
        intent="picker"
        cardWidth={effortOnly ? 344 : Math.max(378, Math.min(anchor.width + 8, 450))}
        estimatedHeight={effortOnly ? 94 : 515}
        onStepBack={browsing && resolvedAgent && !initialAgents ? toggleAgents : undefined}
        onClose={close}
      >
        {(dismiss, maxHeight, keyboardOpen, landscape) => {
          // In landscape both directories are available without an extra tap.
          // Keep the focused field in the same tree while the IME opens, so
          // the query, cursor and the other column's scroll position survive.
          if (!effortOnly && landscape && resolvedAgent && models.length && catalog.length > 1 && !running && !list.busy && !list.failure) {
            const pane = (column:'agents'|'models'):CatalogPane => ({
              column, height:maxHeight, header:null, preview:resolvedAgent.id,
              close:()=>dismiss(), focus:()=>focusField(column),
            })
            const active = (column:typeof field) => !keyboardOpen || field === column
            return (
              <View style={{height:maxHeight, flexDirection:'row'}}>
                <View style={{
                  display:active('agents')?'flex':'none', minWidth:0,
                  flex:keyboardOpen?1:0, width:keyboardOpen?'100%':'39%', maxWidth:keyboardOpen?undefined:365,
                  borderRightWidth:keyboardOpen?0:StyleSheet.hairlineWidth,borderColor:c.border,
                  backgroundColor:keyboardOpen?c.card:c.bg,
                }}>
                  <AgentList agents={catalog} originalId={original?.id} disabled={readOnly} locked={!!runtimeLocked}
                    pane={pane('agents')} side={keyboardOpen} contained onSelect={a=>chooseAgent(a,dismiss)} />
                </View>
                <View style={{flex:1,minWidth:0,display:active('models')?'flex':'none'}}>
                  <ModelGroupList key={resolvedAgent.id} models={models} selected={selected} pane={pane('models')}
                    side={keyboardOpen} contained agentName={resolvedAgent.name}
                    disabled={readOnly||!!resolvedAgent.unavailable}
                    onSelect={m=>commit(dismiss,resolvedAgent,m,m===selected?selectedEffort:'')}/>
                  {!keyboardOpen && maxHeight >= 242 && footer(dismiss)}
                </View>
              </View>
            )
          }
          const searching = keyboardOpen && !effortOnly && (browsing ? catalog.length > 8 : models.length > 6)
          // Keep the same search input mounted when the keyboard changes the
          // available height. Short screens have the separate effort button.
          const fixed = landscape || maxHeight >= 175 || searching
          const level = !browsing && !searching && (effortOnly || maxHeight >= 280) ? footer(dismiss) : null
          const side = landscape || (searching && compactSearch(maxHeight))
          const pane =
            !effortOnly && landscape && !!catalog.length && (browsing || !!models.length)
              ? { header: heading(dismiss), footer: level, height: maxHeight, close: () => dismiss() }
              : undefined
          const content = choices(dismiss, searching, fixed, side, pane)
          return (
            <View style={{ maxHeight: Math.min(maxHeight, 550), paddingTop: effortOnly || side ? 0 : 5 }}>
              {landscape && !pane && (
                <Pressable onPress={() => dismiss()} style={{ padding: 14, alignSelf: 'flex-end' }}>
                  <Txt kind="label">{t('关闭', 'Close')}</Txt>
                </Pressable>
              )}
              {fixed ? (
                content
              ) : (
                <ScrollView style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled">
                  {content}
                  {level}
                </ScrollView>
              )}
              {fixed && !pane && level}
            </View>
          )
        }}
      </AnchorPopup>
    )
  return (
    <Sheet
      title={t('切换代理与模型', 'Switch agent & model')}
      close={close}
      footer={browsing ? undefined : footer}
      tall={catalog.length && catalog.every((a) => a.models.length <= 5) ? 710 : true}
    >
      {choices(close)}
    </Sheet>
  )
}

export function ConversationRenameSheet({
  hostKey,
  conversationId,
  initialTitle,
  close,
}: {
  hostKey: string
  conversationId: string
  initialTitle: string
  close: () => void
}) {
  const { c, dark, t, feedback, notice } = useKit()
  const [value, setValue] = useState(initialTitle)
  const [busy, setBusy] = useState(false)
  const clean = value.trim()
  const canSave = !busy && clean.length > 0 && clean !== initialTitle.trim()

  const save = () => {
    if (!canSave || !mobile.renameConversation) return
    setBusy(true)
    feedback('confirm')
    void mobile
      .renameConversation(hostKey, conversationId, clean)
      .then(() => {
        notice(t('已更新对话标题', 'Conversation renamed'))
        close()
      })
      .catch((err) => {
        setBusy(false)
        notice(problem(err, t))
      })
  }

  return (
    <Sheet title={t('重命名对话', 'Rename conversation')} close={close}>
      <View style={[styles.pad, { gap: 12 }]}>
        <SurfaceCard style={{ paddingHorizontal: 12, paddingVertical: 10 }}>
          <TextInput
            autoFocus
            value={value}
            onChangeText={setValue}
            maxLength={240}
            placeholder={t('输入对话标题…', 'Conversation title…')}
            placeholderTextColor={c.muted}
            keyboardAppearance={dark ? 'dark' : 'light'}
            returnKeyType="done"
            onSubmitEditing={save}
            style={[styles.body, { color: c.text, fontSize: 15.5, padding: 0 }]}
          />
        </SurfaceCard>
        <Button
          variant="primary"
          label={busy ? t('保存中…', 'Saving…') : t('保存标题', 'Save title')}
          disabled={!canSave}
          onPress={save}
        />
      </View>
    </Sheet>
  )
}

export type NativeSubagentEntry = {
  id: string
  displayName: string
  status: string
  generation: number
  activity?: string
  model?: string
  revivable?: boolean
}

type TranscriptEntry = {
  id: string
  kind: string
  role: string
  content: string
  timestamp?: number
}

function transcriptKey(host: string, conversation: string, child: NativeSubagentEntry) {
  return JSON.stringify([host, conversation, child.id, child.generation])
}

export function SubagentHubSheet({
  hostKey,
  conversationId,
  writable,
  online,
  hasActiveRun = false,
  delegations = [],
  initialNativeAgents,
  initialSelectedId,
  onOpenConversation,
  onCancelDelegation,
  close,
}: {
  hostKey: string
  conversationId: string
  writable: boolean
  online: boolean
  hasActiveRun?: boolean
  delegations?: readonly Subagent[]
  initialNativeAgents?: readonly NativeSubagentEntry[]
  initialSelectedId?: string | null
  onOpenConversation?: (conversationId: string) => void
  onCancelDelegation?: (taskId: string, name: string) => void
  close: () => void
}) {
  const { c, dark, t, zh, feedback, notice } = useKit()
  const [agents, setAgents] = useState<NativeSubagentEntry[]>(() =>
    initialNativeAgents ? [...initialNativeAgents] : [],
  )
  const [loading, setLoading] = useState(() => !initialNativeAgents && Boolean(online && mobile.subagentRoster))
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId ?? null)
  const [expandedTranscriptId, setExpandedTranscriptId] = useState<string | null>(initialSelectedId ?? null)
  const rosterRevision = useRef(0)
  const transcriptRevision = useRef(new Map<string, number>())
  const [transcripts, setTranscripts] = useState<
    Record<string, { loading: boolean; entries: TranscriptEntry[]; error?: string }>
  >({})
  const [message, setMessage] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)

  const delegatedThreads = useMemo(
    () => delegations.filter((d) => Boolean(d.threadId || d.currentTaskId)),
    [delegations],
  )

  const refresh = useCallback(() => {
    const revision = ++rosterRevision.current
    if (!mobile.subagentRoster || !online) {
      setLoading(false)
      return
    }
    setLoading(true)
    void mobile
      .subagentRoster(hostKey, conversationId)
      .then((res) => {
        if (revision !== rosterRevision.current) return
        setAgents(res.agents)
        setSelectedId((prev) => {
          if (prev && res.agents.some((a) => a.id === prev)) return prev
          if (initialSelectedId && res.agents.some((a) => a.id === initialSelectedId)) return initialSelectedId
          return res.agents[0]?.id ?? null
        })
      })
      .catch((err) => { if (revision === rosterRevision.current) notice(problem(err, t)) })
      .finally(() => { if (revision === rosterRevision.current) setLoading(false) })
  }, [hostKey, conversationId, online, initialSelectedId, notice, t])

  useEffect(() => {
    refresh()
    return () => { ++rosterRevision.current }
  }, [refresh])

  const loadTranscript = useCallback(
    (ag: NativeSubagentEntry) => {
      if (!online || !mobile.subagentTranscript) return
      const key = transcriptKey(hostKey, conversationId, ag)
      const revision = (transcriptRevision.current.get(key) ?? 0) + 1
      transcriptRevision.current.set(key, revision)
      setTranscripts((prev) => ({
        ...prev,
        [key]: { loading: true, entries: prev[key]?.entries ?? [] },
      }))
      void mobile
        .subagentTranscript(hostKey, conversationId, ag.id, ag.generation)
        .then((page) => {
          if (transcriptRevision.current.get(key) !== revision) return
          setTranscripts((prev) => ({
            ...prev,
            [key]: { loading: false, entries: page.entries.slice(-8) },
          }))
        })
        .catch((err) => {
          if (transcriptRevision.current.get(key) !== revision) return
          setTranscripts((prev) => ({
            ...prev,
            [key]: { loading: false, entries: prev[key]?.entries ?? [], error: problem(err, t) },
          }))
        })
    },
    [hostKey, conversationId, online, t],
  )

  useEffect(() => {
    if (!expandedTranscriptId) return
    const target = agents.find((a) => a.id === expandedTranscriptId)
    if (!target || transcripts[transcriptKey(hostKey, conversationId, target)]) return
    loadTranscript(target)
  }, [expandedTranscriptId, agents, transcripts, loadTranscript, hostKey, conversationId])

  const selectedAgent = useMemo(
    () => (selectedId ? agents.find((a) => a.id === selectedId) : undefined),
    [agents, selectedId],
  )
  const canMessageSelected = Boolean(
    writable && online && selectedAgent && selectedAgent.revivable !== false && mobile.sendSubagent,
  )

  const sendIrc = () => {
    if (!selectedAgent || selectedAgent.revivable === false || !message.trim() || !mobile.sendSubagent || busyId) {
      return
    }
    setBusyId(selectedAgent.id)
    feedback('confirm')
    void mobile
      .sendSubagent(hostKey, conversationId, selectedAgent.id, message.trim(), selectedAgent.generation)
      .then(() => {
        setMessage('')
        notice(t('已向子代理发送消息', 'Message sent to subagent'))
        refresh()
      })
      .catch((err) => notice(problem(err, t)))
      .finally(() => setBusyId(null))
  }

  const hasDelegations = delegatedThreads.length > 0
  const hasNativeAgents = agents.length > 0
  const isEmpty = !loading && !hasDelegations && !hasNativeAgents

  return (
    <Sheet title={t('子代理协作', 'Subagents')} close={close} tall>
      <View style={[styles.pad, { gap: 12 }]}>
        {loading && !hasDelegations && !hasNativeAgents && (
          <Txt kind="meta" style={{ color: c.muted }}>
            {t('正在同步子代理状态…', 'Loading subagents…')}
          </Txt>
        )}
        {isEmpty && (
          <Txt kind="meta" style={{ color: c.muted }}>
            {t('当前对话暂无子代理或委派子任务。', 'No subagents or delegated threads in this conversation.')}
          </Txt>
        )}
        {hasDelegations && (
          <View style={{ gap: 8 }}>
            {hasNativeAgents && (
              <Txt kind="meta" style={{ fontWeight: '600', color: c.secondary }}>
                {t(`委派子对话 · ${delegatedThreads.length}`, `Delegated threads · ${delegatedThreads.length}`)}
              </Txt>
            )}
            {delegatedThreads.map((d) => {
              const live = isDelegationLive(d, online, hasActiveRun)
              const norm = normalizeSubagentStatus(d.status)
              const offlineStale =
                !online && (norm === 'running' || Boolean(d.waitingForInput) || Boolean(d.cancellable))
              const effectiveStatus = live ? 'running' : norm === 'running' ? 'unknown' : norm
              const statusText =
                live && d.waitingForInput
                  ? t('需要回答', 'Needs input')
                  : offlineStale
                    ? t('离线暂存', 'Offline')
                    : formatSubagentStatus(effectiveStatus, zh)
              const canOpen = Boolean(d.threadId && d.threadId !== conversationId && onOpenConversation)
              const canCancel = Boolean(online && writable && d.cancellable && d.currentTaskId && onCancelDelegation)
              return (
                <SurfaceCard
                  key={`${d.id}:${d.currentTaskId ?? ''}`}
                  style={{
                    padding: 12,
                    gap: 6,
                    borderColor: live && d.waitingForInput ? c.warning : c.border,
                    borderWidth: live && d.waitingForInput ? 1 : StyleSheet.hairlineWidth,
                  }}
                >
                  <View style={[styles.row, { justifyContent: 'space-between', gap: 8 }]}>
                    <Pressable
                      accessibilityRole={canOpen ? 'button' : 'text'}
                      disabled={!canOpen}
                      onPress={() => {
                        if (!d.threadId || !onOpenConversation) return
                        feedback('select')
                        close()
                        onOpenConversation(d.threadId)
                      }}
                      style={{ flex: 1, gap: 3 }}
                    >
                      <View style={[styles.row, { gap: 6 }]}>
                        {live ? (
                          <ThinkingOrb size={12} color={d.waitingForInput ? c.warning : c.accent} />
                        ) : (
                          <GitBranch size={13} strokeWidth={1.85} color={norm === 'failed' ? c.danger : c.muted} />
                        )}
                        <Txt kind="label" numberOfLines={1} style={{ flex: 1 }}>
                          {d.name}
                        </Txt>
                      </View>
                      <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ color: live && d.waitingForInput ? c.warning : c.secondary }}>
                        {join(statusText, d.runtime, d.model, d.activity)}
                      </Txt>
                    </Pressable>
                    <View style={[styles.row, { gap: 6, flexShrink: 0 }]}>
                      {canCancel && d.currentTaskId && (
                        <Button
                          variant="secondary"
                          icon={Square}
                          label={t('停止', 'Stop')}
                          onPress={() => onCancelDelegation?.(d.currentTaskId!, d.name)}
                        />
                      )}
                      {canOpen && d.threadId && (
                        <Button
                          variant={live && d.waitingForInput ? 'primary' : 'secondary'}
                          icon={ArrowUpRight}
                          label={live && d.waitingForInput ? t('回答', 'Reply') : t('打开', 'Open')}
                          onPress={() => {
                            feedback('select')
                            close()
                            onOpenConversation?.(d.threadId!)
                          }}
                        />
                      )}
                    </View>
                  </View>
                </SurfaceCard>
              )
            })}
          </View>
        )}
        {hasNativeAgents && (
          <View style={{ gap: 8 }}>
            {hasDelegations && (
              <Txt kind="meta" style={{ fontWeight: '600', color: c.secondary }}>
                {t(`内置子代理 · ${agents.length}`, `Native subagents · ${agents.length}`)}
              </Txt>
            )}
            {agents.map((ag) => {
              const selected = ag.id === selectedId
              const isRunning = online && ag.status === 'running'
              const isTranscriptOpen = expandedTranscriptId === ag.id
              const tr = transcripts[transcriptKey(hostKey, conversationId, ag)]
              const statusLabel = formatNativeSubagentStatus(ag.status, zh)
              return (
                <SurfaceCard
                  key={ag.id}
                  style={{
                    padding: 12,
                    gap: 8,
                    borderColor: selected ? c.accent : c.border,
                    borderWidth: selected ? 1 : StyleSheet.hairlineWidth,
                  }}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: isTranscriptOpen }}
                    onPress={() => {
                      feedback('select')
                      setSelectedId(ag.id)
                      const nextExpanded = isTranscriptOpen ? null : ag.id
                      setExpandedTranscriptId(nextExpanded)
                      if (nextExpanded) loadTranscript(ag)
                    }}
                    style={[styles.row, { justifyContent: 'space-between', gap: 8 }]}
                  >
                    <View style={{ flex: 1, gap: 2 }}>
                      <View style={[styles.row, { gap: 6 }]}>
                        {isRunning && <ThinkingOrb size={12} color={c.sky} />}
                        <Txt kind="label" numberOfLines={1} style={{ flex: 1 }}>
                          {ag.displayName}
                        </Txt>
                      </View>
                      <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ color: c.secondary }}>
                        {join(
                          statusLabel,
                          ag.revivable === false ? t('不可唤醒', 'Not resumable') : undefined,
                          ag.model,
                          ag.activity,
                        )}
                      </Txt>
                    </View>
                    <View style={[styles.row, { gap: 6, flexShrink: 0 }]}>
                      {isRunning && writable && online && !!mobile.killSubagent && (
                        <Button
                          variant="secondary"
                          icon={Square}
                          disabled={busyId === ag.id}
                          label={t('停止', 'Kill')}
                          onPress={() => {
                            if (!mobile.killSubagent) return
                            setBusyId(ag.id)
                            feedback('confirm')
                            void mobile
                              .killSubagent(hostKey, conversationId, ag.id, ag.generation)
                              .then(() => {
                                notice(t('已中止子代理当前回合', 'Subagent stopped'))
                                refresh()
                              })
                              .catch((err) => notice(problem(err, t)))
                              .finally(() => setBusyId(null))
                          }}
                        />
                      )}
                      <ChevronRight
                        size={14}
                        strokeWidth={2}
                        color={c.muted}
                        style={isTranscriptOpen ? { transform: [{ rotate: '90deg' }] } : undefined}
                      />
                    </View>
                  </Pressable>
                  {isTranscriptOpen && (
                    <View
                      style={{
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderColor: c.border,
                        paddingTop: 8,
                        gap: 6,
                      }}
                    >
                      {tr?.loading ? (
                        <Txt kind="meta" style={{ color: c.muted }}>
                          {t('正在加载子代理记录…', 'Loading transcript…')}
                        </Txt>
                      ) : tr?.error ? (
                        <Txt kind="meta" style={{ color: c.danger }}>
                          {tr.error}
                        </Txt>
                      ) : tr?.entries.length ? (
                        tr.entries.map((entry) => (
                          <View
                            key={entry.id}
                            style={{
                              padding: 8,
                              borderRadius: corners.icon,
                              backgroundColor: c.surface,
                              gap: 2,
                            }}
                          >
                            <Txt kind="meta" style={{ fontSize: 11, fontWeight: '600', color: c.muted }}>
                              {entry.role === 'user'
                                ? t('指令', 'Prompt')
                                : entry.role === 'assistant'
                                  ? ag.displayName
                                  : entry.role}
                            </Txt>
                            <Txt kind="meta" selectable numberOfLines={6} style={{ color: c.text, lineHeight: 18 }}>
                              {entry.content}
                            </Txt>
                          </View>
                        ))
                      ) : (
                        <Txt kind="meta" style={{ color: c.muted }}>
                          {t('暂无最近输出记录。', 'No recent transcript entries.')}
                        </Txt>
                      )}
                    </View>
                  )}
                </SurfaceCard>
              )
            })}
            {writable && online && selectedAgent && !!mobile.sendSubagent && (
              <View style={{ gap: 8, paddingTop: 4 }}>
                <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ fontWeight: '600', color: c.secondary }}>
                  {t(`发送给 ${selectedAgent.displayName}`, `Message ${selectedAgent.displayName}`)}
                </Txt>
                {selectedAgent.revivable === false ? (
                  <Txt kind="meta" style={{ color: c.muted }}>
                    {t('该子代理已结束且不可唤醒，无法继续发送消息。', 'This subagent has ended and cannot be resumed.')}
                  </Txt>
                ) : (
                  <>
                    <SurfaceCard style={{ padding: 10 }}>
                      <TextInput
                        multiline
                        value={message}
                        onChangeText={setMessage}
                        maxLength={8000}
                        placeholder={t('向选中的子代理发送补充指令或唤醒它…', 'Send instructions or wake the selected subagent…')}
                        placeholderTextColor={c.muted}
                        keyboardAppearance={dark ? 'dark' : 'light'}
                        style={[styles.body, { color: c.text, fontSize: 14.5, minHeight: 60, textAlignVertical: 'top', padding: 0 }]}
                      />
                    </SurfaceCard>
                    <Button
                      variant="primary"
                      icon={Send}
                      disabled={!canMessageSelected || !message.trim() || Boolean(busyId)}
                      label={t('发送给子代理', 'Send to subagent')}
                      onPress={sendIrc}
                    />
                  </>
                )}
              </View>
            )}
          </View>
        )}
      </View>
    </Sheet>
  )
}

export function ConversationLifecycleRows({
  host: h,
  conversationId,
  title,
  pinned = false,
  archived = false,
  canPin = false,
  onRequestRename,
  onDone,
  onDeleted,
}: {
  host: Host
  conversationId: string
  title: string
  pinned?: boolean
  archived?: boolean
  canPin?: boolean
  onRequestRename: () => void
  onDone?: () => void
  onDeleted?: () => void
}) {
  const { c, t, feedback, notice } = useKit()
  const [busy, setBusy] = useState(false)
  const ask = usePrompt()
  const isBotHome = useMemo(
    () => h.bots.some((b) => b.homeConversationId === conversationId),
    [h.bots, conversationId],
  )
  if (h.status !== 'online' || !h.writable) return null

  return (
    <>
      {!!mobile.renameConversation && (
        <Row
          icon={Pencil}
          disabled={busy}
          title={t('重命名对话', 'Rename conversation')}
          onPress={() => {
            onDone?.()
            onRequestRename()
          }}
        />
      )}
      {canPin && !archived && !!mobile.pinConversation && (
        <Row
          icon={pinned ? PinOff : Pin}
          disabled={busy}
          title={pinned ? t('取消钉住', 'Unpin conversation') : t('钉住对话', 'Pin conversation')}
          onPress={() => {
            if (!mobile.pinConversation) return
            setBusy(true)
            feedback('confirm')
            void mobile
              .pinConversation(h.key, conversationId, !pinned)
              .then(() => {
                notice(pinned ? t('已取消钉住', 'Unpinned') : t('已钉住对话', 'Pinned'))
                onDone?.()
              })
              .catch((err) => notice(problem(err, t)))
              .finally(() => setBusy(false))
          }}
        />
      )}
      {!isBotHome && !!mobile.archiveConversation && (
        <Row
          icon={archived ? ArchiveRestore : Archive}
          disabled={busy}
          title={archived ? t('恢复归档对话', 'Unarchive conversation') : t('归档对话', 'Archive conversation')}
          onPress={() => {
            if (!mobile.archiveConversation) return
            setBusy(true)
            feedback('confirm')
            void mobile
              .archiveConversation(h.key, conversationId, !archived)
              .then(() => {
                notice(archived ? t('已恢复对话', 'Conversation restored') : t('已归档对话', 'Conversation archived'))
                onDone?.()
              })
              .catch((err) => notice(problem(err, t)))
              .finally(() => setBusy(false))
          }}
        />
      )}
      {!isBotHome && !!mobile.deleteConversation && (
        <Row
          icon={Trash2}
          iconColor={c.danger}
          disabled={busy}
          title={t('删除对话', 'Delete conversation')}
          onPress={() => {
            ask(
              t('删除对话', 'Delete conversation'),
              t(`确定要永久删除「${title}」吗？此操作不可撤销。`, `Permanently delete "${title}"? This cannot be undone.`),
              [
                { text: t('取消', 'Cancel'), style: 'cancel' },
                {
                  text: t('删除', 'Delete'),
                  style: 'destructive',
                  onPress: () => {
                    if (!mobile.deleteConversation) return
                    setBusy(true)
                    feedback('confirm')
                    void mobile
                      .deleteConversation(h.key, conversationId)
                      .then(() => {
                        notice(t('已删除对话', 'Conversation deleted'))
                        onDone?.()
                        onDeleted?.()
                      })
                      .catch((err) => notice(problem(err, t)))
                      .finally(() => setBusy(false))
                  },
                },
              ],
            )
          }}
        />
      )}
    </>
  )
}
