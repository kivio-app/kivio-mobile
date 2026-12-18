// Conversation work-state & context UI:
// - WorkProgressStrip (Todo progress, Plan draft/approved + Copy Plan sheet, Goal progress + 7-enum localized criteria sheet)
// - ContextUsageCard (token usage meter, cache reads, compactionError alert, Compact & Clear buttons)
// - CompactionDivider (horizontal pill divider with expandable summary via nsh/base Collapsible)
import { Clipboard, Scroll, Text, View, computed, signal } from 'nsh'
import { Button, Collapsible, Sheet, TextView } from 'nsh/base'
import type {
  CompactionMarker,
  ContextUsage,
  GoalState,
  PlanState,
  TodoItem,
} from '../../src/core/types'
import { currentPalette, formatTokenCount, goalStatusInfo, safeHaptic, tr } from './utils'

// ---------------------------------------------------------------------------
// ContextUsageCard
// ---------------------------------------------------------------------------

export interface ContextUsageCardProps {
  usage: ContextUsage
  compacting?: boolean
  compactionError?: string
  busy?: boolean
  zh?: boolean
  testID?: string
  onCompact?: () => void
  onClear?: () => void
  onClearContext?: () => void
}

export function ContextUsageCard(props: ContextUsageCardProps) {
  const c = () => currentPalette()
  const used = computed(() => Math.max(0, props.usage.usedTokens))
  const limit = computed(() => Math.max(0, props.usage.contextWindowTokens ?? 0))
  const ratio = computed(() => (limit() > 0 ? Math.min(1, used() / limit()) : 0))
  const pct = computed(() => (limit() > 0 ? Math.round(ratio() * 100) : undefined))
  const barColor = computed(() => {
    const r = ratio()
    return r >= 0.85 ? c().danger : r >= 0.7 ? c().warning : c().accent
  })
  const clearHandler = () => props.onClear ?? props.onClearContext
  const disabledActions = computed(() => Boolean(props.busy || props.compacting))

  return (
    <View
      testID={props.testID ?? 'context-usage-card'}
      style={{
        gap: 8,
        padding: 12,
        borderRadius: 14,
        backgroundColor: c().card,
        borderWidth: 1,
        borderColor: c().border,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text style={{ fontSize: 12.5, color: c().muted }}>
          {tr(props.zh, '上下文占用', 'Context usage')}
        </Text>
        <Text style={{ fontSize: 12.5, fontWeight: '600', color: c().text }}>
          {limit() > 0
            ? `${formatTokenCount(used())} / ${formatTokenCount(limit())} · ${pct()}%`
            : `${formatTokenCount(used())} tokens`}
        </Text>
      </View>

      <If when={limit() > 0}>
        <View
          style={{
            height: 6,
            borderRadius: 999,
            backgroundColor: c().surface,
            overflow: 'hidden',
          }}
        >
          <View
            style={{
              height: '100%',
              width: `${Math.max(2, Math.round(ratio() * 100))}%`,
              borderRadius: 999,
              backgroundColor: barColor(),
            }}
          />
        </View>
      </If>

      <If when={Boolean(props.usage.cacheReadTokens)}>
        <Text style={{ fontSize: 11.5, color: c().muted }}>
          {tr(
            props.zh,
            `缓存命中 ${formatTokenCount(props.usage.cacheReadTokens)}`,
            `Cache read ${formatTokenCount(props.usage.cacheReadTokens)}`,
          )}
        </Text>
      </If>

      <If when={Boolean(props.compactionError)}>
        <View style={{ padding: 8, borderRadius: 8, backgroundColor: c().dangerSoft }}>
          <Text style={{ fontSize: 12, lineHeight: 17, color: c().danger }}>
            {tr(
              props.zh,
              `上次压缩失败：${props.compactionError}`,
              `Last compaction failed: ${props.compactionError}`,
            )}
          </Text>
        </View>
      </If>

      <If when={Boolean(props.onCompact || clearHandler())}>
        <View style={{ flexDirection: 'row', gap: 8, paddingTop: 2 }}>
          <If when={Boolean(props.onCompact)}>
            <Button
              testID={props.testID ? `${props.testID}-compact` : 'context-compact-btn'}
              accessibilityLabel={tr(props.zh, '压缩上下文', 'Compact context')}
              disabled={disabledActions()}
              busy={Boolean(props.compacting)}
              onPress={() => {
                safeHaptic('selection')
                props.onCompact?.()
              }}
              style={{
                flex: 1,
                minHeight: 38,
                borderRadius: 999,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: c().surface,
                borderWidth: 1,
                borderColor: c().border,
                opacity: disabledActions() ? 0.55 : 1,
              }}
            >
              <Text style={{ fontSize: 13.5, fontWeight: '600', color: c().text }}>
                {props.compacting
                  ? tr(props.zh, '正在压缩…', 'Compacting…')
                  : tr(props.zh, '✦ 压缩上下文', '✦ Compact')}
              </Text>
            </Button>
          </If>
          <If when={Boolean(clearHandler())}>
            <Button
              testID={props.testID ? `${props.testID}-clear` : 'context-clear-btn'}
              accessibilityLabel={tr(props.zh, '清空上下文', 'Clear context')}
              disabled={disabledActions()}
              onPress={() => {
                safeHaptic('warning')
                clearHandler()?.()
              }}
              style={{
                flex: 1,
                minHeight: 38,
                borderRadius: 999,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: c().surface,
                borderWidth: 1,
                borderColor: c().border,
                opacity: disabledActions() ? 0.55 : 1,
              }}
            >
              <Text style={{ fontSize: 13.5, fontWeight: '600', color: c().text }}>
                {tr(props.zh, '清空上下文', 'Clear')}
              </Text>
            </Button>
          </If>
        </View>
      </If>
    </View>
  )
}

// ---------------------------------------------------------------------------
// CompactionDivider
// ---------------------------------------------------------------------------

export interface CompactionDividerProps {
  marker: CompactionMarker
  zh?: boolean
  testID?: string
}

export function CompactionDivider(props: CompactionDividerProps) {
  const c = () => currentPalette()
  const open = signal(false)
  const isClear = computed(() => props.marker.kind === 'clear')
  const expandable = computed(() => !isClear() && Boolean(props.marker.summary?.trim()))

  const label = computed(() => {
    if (isClear()) return tr(props.zh, '上下文已清空', 'Context cleared')
    if (props.marker.beforeTokens && props.marker.afterTokens) {
      return tr(
        props.zh,
        `上下文已压缩 · ${formatTokenCount(props.marker.beforeTokens)} → ${formatTokenCount(props.marker.afterTokens)}`,
        `Context compacted · ${formatTokenCount(props.marker.beforeTokens)} → ${formatTokenCount(props.marker.afterTokens)}`,
      )
    }
    return tr(props.zh, '上下文已压缩', 'Context compacted')
  })

  return (
    <View
      testID={props.testID ?? `compaction-divider-${props.marker.id}`}
      style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4, gap: 6 }}
    >
      <Collapsible
        open={open()}
        reveal
        content={
          <If when={Boolean(props.marker.summary)}>
            <View
              selectable
              style={{
                padding: 12,
                borderRadius: 12,
                backgroundColor: c().card,
                borderWidth: 1,
                borderColor: c().border,
              }}
            >
              <Text style={{ fontSize: 13, lineHeight: 19, color: c().secondary }}>
                {props.marker.summary}
              </Text>
            </View>
          </If>
        }
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <View style={{ flex: 1, height: 1, backgroundColor: c().border }} />
          <Button
            disabled={!expandable()}
            expanded={expandable() ? open() : undefined}
            accessibilityLabel={label()}
            onPress={() => {
              if (!expandable()) return
              safeHaptic('selection')
              open.update((v) => !v)
            }}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
              paddingHorizontal: 10,
              paddingVertical: 4,
              borderRadius: 999,
              backgroundColor: c().surface,
              borderWidth: 1,
              borderColor: c().border,
            }}
          >
            <Text style={{ fontSize: 11.5, color: isClear() ? c().muted : c().indigo }}>
              {isClear() ? '⌫' : '✦'}
            </Text>
            <Text style={{ fontSize: 11.5, fontWeight: '500', color: c().secondary }}>{label()}</Text>
            <If when={expandable()}>
              <Text style={{ fontSize: 11, color: c().muted }}>{open() ? '▾' : '▸'}</Text>
            </If>
          </Button>
          <View style={{ flex: 1, height: 1, backgroundColor: c().border }} />
        </View>
      </Collapsible>
    </View>
  )
}

// ---------------------------------------------------------------------------
// WorkProgressStrip (Todos + Goal + Plan with native Sheets)
// ---------------------------------------------------------------------------

export interface WorkProgressStripProps {
  todos?: TodoItem[]
  plan?: PlanState
  goal?: GoalState
  /** When true, show the Todo pill even after all todos are completed. */
  showCompletedTodos?: boolean
  zh?: boolean
  testID?: string
  onCopyPlan?: (planText: string) => void
}

export function WorkProgressStrip(props: WorkProgressStripProps) {
  const c = () => currentPalette()
  const activeSheet = signal<'todos' | 'plan' | 'goal' | null>(null)
  const copiedPlan = signal(false)

  const todoList = computed(() => props.todos ?? [])
  const hasIncompleteTodos = computed(() =>
    todoList().some((x) => x.status !== 'completed' && x.status !== 'cancelled'),
  )
  const showTodos = computed(() =>
    props.showCompletedTodos ? todoList().length > 0 : hasIncompleteTodos(),
  )
  const hasPlan = computed(() => Boolean(props.plan?.plan?.trim()))
  const hasGoal = computed(() =>
    Boolean(props.goal && (props.goal.objective?.trim() || props.goal.criteria.length > 0)),
  )
  const showStrip = computed(() => showTodos() || hasPlan() || hasGoal())

  const todoDone = computed(() => todoList().filter((x) => x.status === 'completed').length)
  const todoTotal = computed(() => todoList().length)
  const activeTodo = computed(() => todoList().find((x) => x.status === 'in_progress'))

  const goalDone = computed(() => props.goal?.criteria.filter((x) => x.verified).length ?? 0)
  const goalTotal = computed(() => props.goal?.criteria.length ?? 0)
  const goalMeta = computed(() => (props.goal ? goalStatusInfo(props.goal.status, props.zh) : undefined))

  const goalToneColor = computed(() => {
    const tone = goalMeta()?.tone
    if (tone === 'success') return c().success
    if (tone === 'danger') return c().danger
    if (tone === 'warning') return c().warning
    if (tone === 'muted') return c().muted
    return c().accent
  })

  const planBadge = computed(() => {
    if (!props.plan) return ''
    if (props.plan.status === 'approved') return tr(props.zh, '已批准', 'Approved')
    if (props.plan.status === 'draft') return tr(props.zh, '草稿', 'Draft')
    return ''
  })

  const handleCopyPlan = () => {
    const planText = props.plan?.plan
    if (!planText) return
    void Clipboard.writeText(planText)
      .then(() => {
        copiedPlan.set(true)
        safeHaptic('success')
        props.onCopyPlan?.(planText)
        setTimeout(() => copiedPlan.set(false), 1600)
      })
      .catch(() => {
        props.onCopyPlan?.(planText)
      })
  }

  return (
    <If when={showStrip() || activeSheet() !== null}>
      <View testID={props.testID ?? 'work-progress-strip'}>
        <If when={showStrip()}>
          <Scroll
            horizontal
            scrollbar={false}
            contentStyle={{
              flexDirection: 'row',
              alignItems: 'center',
              paddingHorizontal: 12,
              paddingVertical: 6,
              gap: 8,
            }}
          >
            <If when={showTodos()}>
              <Button
                testID={props.testID ? `${props.testID}-todos-pill` : 'work-strip-todos'}
                accessibilityLabel={tr(props.zh, '查看代理待办清单', 'View agent checklist')}
                onPress={() => {
                  safeHaptic('selection')
                  activeSheet.set('todos')
                }}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  minHeight: 32,
                  maxWidth: 260,
                  paddingHorizontal: 11,
                  paddingVertical: 5,
                  borderRadius: 999,
                  backgroundColor: c().surface,
                  borderWidth: 1,
                  borderColor: activeTodo() ? c().softLine : c().border,
                }}
              >
                <View
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 4,
                    backgroundColor: activeTodo() ? c().accent : c().success,
                  }}
                />
                <Text
                  style={{
                    fontSize: 12.5,
                    fontWeight: '600',
                    color: c().text,
                    numberOfLines: 1,
                  }}
                >
                  {activeTodo()
                    ? `${todoDone()}/${todoTotal()} · ${activeTodo()!.content}`
                    : tr(props.zh, `待办 ${todoDone()}/${todoTotal()}`, `Tasks ${todoDone()}/${todoTotal()}`)}
                </Text>
                <Text style={{ fontSize: 12, color: c().muted }}>›</Text>
              </Button>
            </If>

            <If when={hasGoal()}>
              <Button
                testID={props.testID ? `${props.testID}-goal-pill` : 'work-strip-goal'}
                accessibilityLabel={tr(props.zh, '查看目标验收进度', 'View goal criteria')}
                onPress={() => {
                  safeHaptic('selection')
                  activeSheet.set('goal')
                }}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  minHeight: 32,
                  maxWidth: 240,
                  paddingHorizontal: 11,
                  paddingVertical: 5,
                  borderRadius: 999,
                  backgroundColor: c().surface,
                  borderWidth: 1,
                  borderColor:
                    goalMeta()?.tone === 'success' || goalMeta()?.tone === 'danger'
                      ? goalToneColor()
                      : c().border,
                }}
              >
                <Text style={{ fontSize: 12, color: goalToneColor() }}>◎</Text>
                <Text
                  style={{
                    fontSize: 12.5,
                    fontWeight: '600',
                    color: c().text,
                    numberOfLines: 1,
                  }}
                >
                  {goalTotal() > 0
                    ? tr(props.zh, `目标 ${goalDone()}/${goalTotal()}`, `Goal ${goalDone()}/${goalTotal()}`)
                    : props.goal?.objective || tr(props.zh, '目标进度', 'Goal')}
                </Text>
                <If when={Boolean(goalMeta()?.label)}>
                  <Text style={{ fontSize: 11.5, fontWeight: '600', color: goalToneColor() }}>
                    {goalMeta()!.label}
                  </Text>
                </If>
                <Text style={{ fontSize: 12, color: c().muted }}>›</Text>
              </Button>
            </If>

            <If when={hasPlan()}>
              <Button
                testID={props.testID ? `${props.testID}-plan-pill` : 'work-strip-plan'}
                accessibilityLabel={tr(props.zh, '查看执行方案', 'View plan')}
                onPress={() => {
                  safeHaptic('selection')
                  activeSheet.set('plan')
                }}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  minHeight: 32,
                  paddingHorizontal: 11,
                  paddingVertical: 5,
                  borderRadius: 999,
                  backgroundColor: c().surface,
                  borderWidth: 1,
                  borderColor: props.plan?.status === 'approved' ? c().success : c().border,
                }}
              >
                <Text style={{ fontSize: 12, color: c().secondary }}>▤</Text>
                <Text style={{ fontSize: 12.5, fontWeight: '600', color: c().text }}>
                  {tr(props.zh, '执行方案', 'Plan')}
                </Text>
                <If when={Boolean(planBadge())}>
                  <Text
                    style={{
                      fontSize: 11.5,
                      fontWeight: '600',
                      color: props.plan?.status === 'approved' ? c().success : c().warning,
                    }}
                  >
                    {planBadge()}
                  </Text>
                </If>
                <Text style={{ fontSize: 12, color: c().muted }}>›</Text>
              </Button>
            </If>
          </Scroll>
        </If>

        {/* Todos Sheet */}
        <Sheet
          open={activeSheet() === 'todos'}
          onOpenChange={(e) => {
            if (!e.open) activeSheet.set(null)
          }}
          side="bottom"
          closeOnSwipe
          detents={['medium', 'large']}
          grabber
          accessibilityLabel={tr(props.zh, '代理待办清单', 'Agent checklist')}
          popupStyle={{
            backgroundColor: c().elevated,
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            padding: 16,
            gap: 12,
          }}
          backdropStyle={{ backgroundColor: c().scrim }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={{ fontSize: 17, fontWeight: '600', color: c().text }}>
              {tr(
                props.zh,
                `代理待办 (${todoDone()}/${todoTotal()})`,
                `Checklist (${todoDone()}/${todoTotal()})`,
              )}
            </Text>
            <Button onPress={() => activeSheet.set(null)} style={{ paddingHorizontal: 8, paddingVertical: 4 }}>
              <Text style={{ fontSize: 14, color: c().muted }}>{tr(props.zh, '关闭', 'Close')}</Text>
            </Button>
          </View>
          <Scroll style={{ flex: 1 }} contentStyle={{ gap: 8, paddingBottom: 20 }}>
            <Each of={todoList()} key={(item) => item.id}>
              {(item) => {
                const done = () => item().status === 'completed'
                const active = () => item().status === 'in_progress'
                const cancelled = () => item().status === 'cancelled'
                return (
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'flex-start',
                      gap: 10,
                      padding: 12,
                      borderRadius: 12,
                      backgroundColor: active() ? c().soft : c().surface,
                      borderWidth: 1,
                      borderColor: active() ? c().softLine : c().border,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 14,
                        fontWeight: '700',
                        color: done() ? c().success : active() ? c().accent : c().muted,
                      }}
                    >
                      {done() ? '✓' : active() ? '◉' : cancelled() ? '✕' : '○'}
                    </Text>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text
                        style={{
                          fontSize: 14.5,
                          lineHeight: 20,
                          fontWeight: active() ? '600' : '400',
                          color: done() || cancelled() ? c().muted : c().text,
                        }}
                      >
                        {item().content}
                      </Text>
                      <If when={Boolean(item().description)}>
                        <Text style={{ fontSize: 12.5, color: c().secondary }}>{item().description}</Text>
                      </If>
                    </View>
                  </View>
                )
              }}
            </Each>
          </Scroll>
        </Sheet>

        {/* Goal Sheet */}
        <Sheet
          open={activeSheet() === 'goal'}
          onOpenChange={(e) => {
            if (!e.open) activeSheet.set(null)
          }}
          side="bottom"
          closeOnSwipe
          detents={['medium', 'large']}
          grabber
          accessibilityLabel={tr(props.zh, '目标与验收标准', 'Goal & criteria')}
          popupStyle={{
            backgroundColor: c().elevated,
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            padding: 16,
            gap: 12,
          }}
          backdropStyle={{ backgroundColor: c().scrim }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={{ fontSize: 17, fontWeight: '600', color: c().text }}>
              {tr(props.zh, '目标与验收标准', 'Goal & criteria')}
            </Text>
            <Button onPress={() => activeSheet.set(null)} style={{ paddingHorizontal: 8, paddingVertical: 4 }}>
              <Text style={{ fontSize: 14, color: c().muted }}>{tr(props.zh, '关闭', 'Close')}</Text>
            </Button>
          </View>
          <If when={props.goal}>
            {(goal) => (
              <Scroll style={{ flex: 1 }} contentStyle={{ gap: 10, paddingBottom: 20 }}>
                <If when={Boolean(goal().objective)}>
                  <View
                    style={{
                      padding: 14,
                      borderRadius: 14,
                      backgroundColor: c().card,
                      borderWidth: 1,
                      borderColor: c().border,
                      gap: 5,
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                      <Text style={{ fontSize: 12, color: c().muted }}>{tr(props.zh, '目标', 'Objective')}</Text>
                      <If when={Boolean(goalMeta()?.label)}>
                        <Text style={{ fontSize: 12, fontWeight: '600', color: goalToneColor() }}>
                          {goalMeta()!.label}
                        </Text>
                      </If>
                    </View>
                    <Text style={{ fontSize: 15, lineHeight: 21, fontWeight: '600', color: c().text }}>
                      {goal().objective}
                    </Text>
                    <If when={Boolean(goal().progressSummary || goal().statusReason)}>
                      <Text
                        style={{
                          fontSize: 12.5,
                          color: goalMeta()?.tone === 'danger' ? c().danger : c().muted,
                        }}
                      >
                        {[goal().progressSummary, goal().statusReason].filter(Boolean).join(' · ')}
                      </Text>
                    </If>
                  </View>
                </If>

                <Each of={goal().criteria} key={(cr) => cr.id}>
                  {(cr) => (
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'flex-start',
                        gap: 10,
                        padding: 12,
                        borderRadius: 12,
                        backgroundColor: c().surface,
                        borderWidth: 1,
                        borderColor: cr().verified ? c().success : c().border,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 14,
                          fontWeight: '700',
                          color: cr().verified ? c().success : c().muted,
                        }}
                      >
                        {cr().verified ? '✓' : '○'}
                      </Text>
                      <View selectable style={{ flex: 1, gap: 4 }}>
                        <Text style={{ fontSize: 14.5, lineHeight: 20, color: c().text }}>
                          {cr().text}
                        </Text>
                        <If when={Boolean(cr().evidence)}>
                          <Text style={{ fontSize: 12.5, lineHeight: 18, color: c().secondary }}>
                            {cr().evidence}
                          </Text>
                        </If>
                      </View>
                    </View>
                  )}
                </Each>
              </Scroll>
            )}
          </If>
        </Sheet>

        {/* Plan Sheet */}
        <Sheet
          open={activeSheet() === 'plan'}
          onOpenChange={(e) => {
            if (!e.open) activeSheet.set(null)
          }}
          side="bottom"
          closeOnSwipe
          detents={['medium', 'large']}
          grabber
          accessibilityLabel={props.plan?.title || tr(props.zh, '执行方案', 'Execution plan')}
          popupStyle={{
            backgroundColor: c().elevated,
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            padding: 16,
            gap: 12,
          }}
          backdropStyle={{ backgroundColor: c().scrim }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={{ fontSize: 17, fontWeight: '600', color: c().text, numberOfLines: 1 }}>
                {props.plan?.title || tr(props.zh, '执行方案', 'Execution plan')}
              </Text>
              <If when={Boolean(planBadge())}>
                <View
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 2,
                    borderRadius: 999,
                    backgroundColor:
                      props.plan?.status === 'approved' ? c().successSoft : c().warningSoft,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 11.5,
                      fontWeight: '600',
                      color: props.plan?.status === 'approved' ? c().success : c().warning,
                    }}
                  >
                    {planBadge()}
                  </Text>
                </View>
              </If>
            </View>
            <Button
              testID={props.testID ? `${props.testID}-copy-plan` : 'work-strip-copy-plan'}
              accessibilityLabel={tr(props.zh, '复制方案', 'Copy plan')}
              onPress={handleCopyPlan}
              style={{
                paddingHorizontal: 11,
                paddingVertical: 6,
                borderRadius: 999,
                backgroundColor: c().surface,
                borderWidth: 1,
                borderColor: c().border,
              }}
            >
              <Text style={{ fontSize: 12.5, fontWeight: '600', color: copiedPlan() ? c().success : c().text }}>
                {copiedPlan()
                  ? tr(props.zh, '✓ 已复制方案', '✓ Copied plan')
                  : tr(props.zh, '复制方案', 'Copy plan')}
              </Text>
            </Button>
          </View>
          <Scroll style={{ flex: 1 }} contentStyle={{ paddingBottom: 20 }}>
            <If when={Boolean(props.plan?.plan)}>
              <TextView
                markdown={props.plan!.plan!}
                options={{ math: true, alerts: true, links: true }}
                selectable
                codeBlockActions={[{ id: 'copy' }]}
              />
            </If>
          </Scroll>
        </Sheet>
      </View>
    </If>
  )
}
