import { corners } from './corners'
import { outstandingGoals } from './phoneTaskTurn'
import { MotionPress as Pressable } from './phoneMotion'
import React, { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Animated, Linking, StyleSheet, Text, View, useWindowDimensions } from 'react-native'
import { LivingBot } from './botMotion'
import { PhoneDisclosure } from './phoneDisclosure'
import { searchHistoryTitle, workDisclosure } from './phoneWork'
import { chartFit } from './chartLayout'
import { PhoneTrend } from './phoneTrend'
import {
  AppWindow,
  ArrowUpRight,
  Calendar,
  Calculator,
  Check,
  ChevronDown,
  Clock,
  CircleAlert,
  FileText,
  Globe,
  ListChecks,
  ChartNoAxesCombined,
  Table2,
  MapPin,
  Monitor,
  MousePointer2,
  ContactRound,
  MessageCircle,
  MessageCircleCheck,
  Send,
  NotebookPen,
  ScanText,
  Smartphone,
  Sparkles,
  Terminal,
  Image,
  Battery,
  Keyboard,
  ArrowDownUp,
  Search,
  BookmarkPlus,
  Cpu,
  Plus,
  Minus,
  RotateCcw,
  type LucideIcon,
} from 'lucide-react-native'
import type { ToolEvent, Turn, Progress } from '../../modules/kivio-agent'
import { useKit } from './kit'
import { TaskChecklist } from './phoneStage'
import { animateLayout, RevealMotion, useRotation } from './gestures'
import { snippetAnswer, traceGroups, type TraceGroup, type TraceStep } from './phoneTrace'
import { builtinSkills } from './phoneSkills'
import { usePrompt } from './prompts'
import {
  imageAfterInspection,
  incompleteTask,
  messageOutcome,
  phoneActivity,
  chartFocus,
  chartValue,
  compareValues,
  scaleFor,
  tableValues,
  amountFor,
  portion,
  type Recipe,
  type Values,
  type Sequence,
  type Visual,
} from './phoneVisual'

import labels from '../../modules/kivio-agent/android/src/main/resources/phone-tools.json'

const icons: Record<keyof typeof labels.tools, LucideIcon> = {
  plan: ListChecks,
  personal_search: ContactRound,
  app_search: Search,
  retry: RotateCcw,
  verify: Check,
  ocr: ScanText,
  calendar_saved: Calendar,
  review: ListChecks,
  status: Smartphone,
  document: FileText,
  draft_file: NotebookPen,
  prepare_action: AppWindow,
  prepare_phone_task: Smartphone,
  screen_text: ScanText,
  screen_image: Image,
  screen_system: ScanText,
  screen_ocr: ScanText,
  screen_vision: Image,
  screen_fallback: ScanText,
  screen_read: Smartphone,
  search: Globe,
  inspect: Search,
  calculate_local: Calculator,
  calculate: Calculator,
  navigate: AppWindow,
  nodes: ScanText,
  vision: Image,
  open: AppWindow,
  tap: MousePointer2,
  find_contact: ContactRound,
  contact_pinyin: Search,
  contact_initials: Search,
  contact_image: ScanText,
  chat_image: ScanText,
  open_chat: MessageCircle,
  compose_text: Keyboard,
  submit_text: Send,
  message_verified: MessageCircleCheck,
  scroll: ArrowDownUp,
  type: Keyboard,
  phone: Smartphone,
  calendar: Calendar,
  timer: Clock,
  alarm: Clock,
  map: MapPin,
  computer: Monitor,
  linux: Terminal,
  battery: Battery,
  panel: AppWindow,
}
const row = { flexDirection: 'row', alignItems: 'center' } as const

function Arrow({ open }: { open: boolean }) {
  const { c, reduceMotion } = useKit()
  const rotation = useRotation(open, reduceMotion)
  return <Animated.View style={rotation}><ChevronDown size={16} color={c.muted} /></Animated.View>
}

function ActionResult({ item }: { item: TraceStep }) {
  const { c, t, notice } = useKit()
  const ask = usePrompt()
  return (
    <View style={[row, { alignItems: 'flex-start', gap: 10, paddingVertical: 5 }]}>
      <View style={{
        marginTop: 8, width: 5, height: 5, borderRadius: 2.5,
        backgroundColor: item.failed ? c.danger : item.running ? c.accent : c.muted,
      }} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: 14, lineHeight: 20, color: c.secondary, fontWeight: '500' }}>
          {item.title}
        </Text>
        {item.queries.map((query, i) => (
          <Text key={i} selectable style={{ fontSize: 13, lineHeight: 19, color: c.secondary }}>
            {t('搜索词', 'Query')}{item.queries.length > 1 ? ' ' + (i + 1) : ''} · {query}
          </Text>
        ))}
        <Text style={{ color: item.failed ? c.danger : item.running ? c.accent : c.muted, fontSize: 13, lineHeight: 19 }}>
          {[item.outcome, item.diagnostic, item.elapsed].filter(Boolean).join(' · ')}
        </Text>
        {item.links.map(({ host, url }, i) => (
          <Pressable
            key={i}
            accessibilityRole="link"
            accessibilityLabel={t('查看来源', 'View source') + ' · ' + host}
            style={({ pressed }) => [row, { gap: 6, minHeight: 44, opacity: pressed ? 0.55 : 1 }]}
            onPress={() => ask(t('在浏览器打开？', 'Open in browser?'), url, [
              { text: t('取消', 'Cancel'), style: 'cancel' },
              { text: t('打开', 'Open'), onPress: () => Linking.openURL(url).catch(() => notice(t('无法打开链接', 'Can’t open this link.'))) },
            ])}
          >
            <Text numberOfLines={1} style={{ flexShrink: 1, color: c.accent, fontSize: 14 }}>{host}</Text>
            <ArrowUpRight size={14} color={c.accent} />
          </Pressable>
        ))}
      </View>
    </View>
  )
}

function ActivityGroup({ group, last, expanded, toggle }: {
  group: TraceGroup
  last: boolean
  expanded: boolean
  toggle: () => void
}) {
  const { c, t } = useKit()
  const latest = group.items.find((item) => item.running) ?? group.items[group.items.length - 1]
  const Icon = Object.hasOwn(icons, latest.kind) ? icons[latest.kind as keyof typeof icons] : Cpu
  const tone = group.running ? c.accent : group.failed ? c.danger : c.muted
  const count = group.units > 1 ? t(group.units + ' 次', group.units + ' actions') : ''
  const heading = [group.title, count].filter(Boolean).join(' · ')
  const failed = group.failed && group.items.length > 1
    ? t(group.failed + ' 次未完成', group.failed + ' incomplete') : ''
  const summary = [failed, latest.subtitle !== group.title && latest.subtitle, latest.outcome].filter(Boolean).join(' · ')
  return (
    <View style={[row, { alignItems: 'stretch', gap: 9 }]}>
      <View style={{ width: 20, alignItems: 'center', paddingTop: 13 }} pointerEvents="none">
        <Icon size={16} color={tone} strokeWidth={1.8} />
        {!last && <View style={{ width: 1, flex: 1, marginTop: 5, marginBottom: -8, backgroundColor: c.border }} />}
      </View>
      <View style={{ flex: 1 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={[heading, summary].join('，')}
          onPress={toggle}
          style={({ pressed }) => [row, { minHeight: 44, gap: 8, paddingVertical: 8, opacity: pressed ? 0.6 : 1 }]}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ fontSize: 15, fontWeight: '600', color: group.running ? c.accent : c.secondary, lineHeight: 21 }}>
              {heading}
            </Text>
            {!expanded && <Text
              numberOfLines={2}
              style={{ fontSize: 13, lineHeight: 19, color: group.failed || group.running ? tone : c.muted }}
            >{summary}</Text>}
          </View>
          <Arrow open={expanded} />
        </Pressable>
        <PhoneDisclosure open={expanded}>
          {() => <View style={{ gap: 2, paddingBottom: 7 }}>
            {group.items.map(item => <ActionResult key={item.key} item={item} />)}
          </View>}
        </PhoneDisclosure>
      </View>
    </View>
  )
}

export function ToolCards({ turn, live, activity, paused, running, save, saved, onView, stage, replying, mascot, portrait }: {
  stage?: string
  replying: boolean
  mascot?: string
  portrait?: string
  onView?: (v: { toolsExpanded?: boolean; toolDetails?: number[] }) => void
  saved?: boolean
  turn: Turn
  live?: Progress
  activity?: ToolEvent[]
  paused?: boolean
  running: boolean
  save?: () => void
}) {
  const { c, feedback, t, zh, reduceMotion } = useKit()
  const [manual, choose] = useState<boolean>()
  const [choices, remember] = useState(new Map<string, boolean>())
  const { rows, receipts } = phoneActivity(turn, running ? live : undefined, activity)
  const { groups, total, retries } = traceGroups(rows, t, paused)
  const goals = turn.reported ? turn.checklist : undefined
  const missing = running ? [] : outstandingGoals(turn)
  const busy = !turn.reported && (running || !!activity)
  const outcome = busy ? undefined : messageOutcome(turn)
  const inspected = imageAfterInspection(turn)
  const showCompletion = !inspected && turn.completed
  const bad = !busy && incompleteTask(turn, receipts)
  const basis = !busy && !bad && snippetAnswer(turn, receipts, t)
  const canSave = !busy && !bad && !!turn.completed && (!inspected || turn.art?.status === 'done') &&
    !!turn.procedure?.length && !!save
  const summary = !!goals?.length || groups.length > 0
  const waiting = !summary && stage !== undefined && !paused && busy && !replying
  if (!outcome && !summary && !turn.skill && !canSave && !waiting) return null
  // One brief pose between rests keeps the user's avatar and leaves idle
  // frames to on-device inference. The label still follows every new phase.
  const indicator = busy && !paused
    ? <LivingBot size={22} working restMs={4550} mascot={mascot} portrait={portrait} />
    : null
  const { open, label } = workDisclosure({
    busy, paused, stage, replying, groups, manual, saved: turn.toolsExpanded,
  }, t)
  const searchTitle = !busy && !outcome && !paused ? searchHistoryTitle(turn, receipts, t) : ''
  const status = outcome === 'unverified' ? t('发送结果待核实', 'Send unconfirmed')
    : outcome === 'failed' ? t('应用提示发送失败', 'App reported a send failure')
    : label || searchTitle || (bad ? t('有步骤未完成', 'Incomplete')
    : inspected ? t('查阅记录', 'Reading activity')
    : basis || (showCompletion ? t('任务完成', 'Completed') : t('操作记录', 'Activity')))
  const title = [
    status,
    !searchTitle && !inspected && goals && goals.length > 1 && t('目标 ', 'Goals ') + goals.filter(g => g.state === 'done').length + '/' + goals.length,
    total > 0 && (!busy || !open) && t(total + ' 步', total + (total === 1 ? ' step' : ' steps')),
    retries > 0 && t('重试 ' + retries + ' 次', retries + (retries === 1 ? ' retry' : ' retries')),
  ].filter(Boolean).join(' · ')
  const savedOpen = (group: TraceGroup) => group.items.some(item => turn.toolDetails?.includes(item.index))
  const groupOpen = (group: TraceGroup) => choices.get(group.key) ?? savedOpen(group)
  function press() {
    feedback('select')
  }
  function toggleGroup(group: TraceGroup) {
    press()
    choose(true)
    const next = new Map(choices).set(group.key, !groupOpen(group))
    remember(next)
    if (busy) return
    const expanded = groups.filter(item => next.get(item.key) ?? savedOpen(item))
    onView?.({ toolsExpanded: true, toolDetails: expanded.map(item => item.items[0].index) })
  }
  return (
    <View style={{ gap: 3 }}>
      {waiting && (
        <View style={[row, { gap: 9, minHeight: 44 }]}>
          {indicator}
          <View style={{ flexShrink: 1 }} accessibilityLiveRegion="polite">
            <RevealMotion key={label} reduce={reduceMotion} offset={3} duration={125} initialOpacity={0.72}>
              <Text style={{ color: c.secondary, fontSize: 14.5, lineHeight: 21 }}>{label}</Text>
            </RevealMotion>
          </View>
        </View>
      )}
      {(summary || turn.skill || bad || canSave || (showCompletion && !basis)) && (
        <View style={[row, { flexWrap: 'wrap', gap: 7 }]}>
          {summary ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: open }}
              accessibilityLabel={title}
              accessibilityLiveRegion={busy ? 'polite' : 'none'}
              onPress={() => {
                press()
                choose(!open)
                if (!busy) onView?.({ toolsExpanded: !open })
              }}
              style={({ pressed }) => [row, { flexShrink: 1, gap: 9, minHeight: 44, opacity: pressed ? 0.55 : 1 }]}
            >
              <View style={{ width: 22, alignItems: 'center' }}>
                {searchTitle ? <Globe size={16} color={c.muted} />
                  : bad ? <CircleAlert size={16} color={c.warning} />
                  : indicator ?? <ListChecks size={17} color={c.muted} />}
              </View>
              <View style={{ flexShrink: 1 }}>
                <RevealMotion key={status} animate={busy} reduce={reduceMotion} offset={3} duration={125} initialOpacity={0.72}>
                  <Text style={{ fontWeight: '500', fontSize: 14, lineHeight: 20, color: busy ? c.text : c.secondary }}>{title}</Text>
                </RevealMotion>
              </View>
              <Arrow open={open} />
            </Pressable>
          ) : bad || (showCompletion && !basis) ? (
            <View style={[row, { gap: 7, minHeight: 34, flexShrink: 1 }]}>
              {bad ? <CircleAlert size={15} color={c.warning} /> : <ListChecks size={15} color={c.success} />}
              <Text style={{ color: c.secondary, fontSize: 13, flexShrink: 1 }}>{status}</Text>
            </View>
          ) : null}
          {!!turn.skill && (
            <View style={[row, { flexShrink: 1, gap: 5, minHeight: 30 }]}>
              <Sparkles size={13} color={c.accent} />
              <Text style={{ color: c.muted, fontSize: 13, flexShrink: 1 }} numberOfLines={1}>
                {builtinSkills(zh).find(s => s.id === turn.skill?.id)?.name ?? turn.skill.name}
              </Text>
            </View>
          )}
          {canSave && (
            <Pressable
              accessibilityRole="button"
              onPress={save}
              style={({ pressed }) => [row, { gap: 4, marginLeft: 'auto', minHeight: 44, opacity: pressed ? 0.55 : 1 }]}
            >
              {saved ? <Sparkles size={15} color={c.accent} /> : <BookmarkPlus size={15} color={c.accent} />}
              <Text style={{ color: c.accent, fontSize: 13 }}>{saved ? t('查看技能', 'View skill') : t('存为技能', 'Save skill')}</Text>
            </Pressable>
          )}
        </View>
      )}
      {!open && !searchTitle && missing.length > 0 && (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: false }}
          onPress={() => { press(); choose(true); onView?.({ toolsExpanded: true }) }}
          style={{ paddingVertical: 9, paddingHorizontal: 12, gap: 4, backgroundColor: c.surface, borderRadius: corners.field }}>
          <Text style={{ color: c.secondary, fontSize: 14, lineHeight: 20 }} numberOfLines={3}>
            {t('待核实', 'To verify')} · {[missing[0].app, missing[0].goal].filter(Boolean).join(' · ')}
          </Text>
          <Text style={{ color: c.accent, fontSize: 13 }}>
            {missing.length === 1 ? t('查看核对记录', 'Review activity')
              : t(`查看全部 ${missing.length} 项缺口`, `Review ${missing.length} outstanding items`)}
          </Text>
        </Pressable>
      )}
      {summary && <PhoneDisclosure open={open} enter={busy}>
        {() => <>
          {!!goals?.length && <TaskChecklist goals={goals} />}
          {groups.map((group, index) => (
            <ActivityGroup key={group.key} group={group} last={index === groups.length - 1}
              expanded={groupOpen(group)} toggle={() => toggleGroup(group)} />
          ))}
        </>}
      </PhoneDisclosure>}
    </View>
  )
}

type InitialPlot = { focus?: number; table?: boolean; baseline?: number; onPlot?: (index: number, table: boolean, baseline: number) => void }
function Meter({ chart, focus, table, baseline, onPlot }: { chart: Values } & InitialPlot) {
  const { c, feedback, reduceMotion, t } = useKit()
  const { fontScale, width: windowWidth } = useWindowDimensions()
  const shape = scaleFor(chart.items)
  const rows = useMemo(() => tableValues(chart), [chart])
  const [current, choose] = useState(
    focus !== undefined && Number.isInteger(focus) && focus >= 0 && focus < chart.items.length
      ? focus
      : chartFocus(chart),
  )
  const [width, setWidth] = useState(() => Math.max(1, windowWidth - 72))
  const idx = Math.min(current, chart.items.length - 1)
  const active = rows[idx]
  const [base, pin] = useState(baseline ?? -1)
  useEffect(() => pin(baseline ?? -1), [baseline, chart.title, chart.items.length])
  const comparison = compareValues(chart, idx, base)
  const anchor = comparison ? base : -1
  function setBaseline(index: number) {
    feedback('select')
    animateLayout(reduceMotion)
    pin(index)
    onPlot?.(idx, grid, index)
  }
  const select = (i: number) => {
    if (idx !== i) {
      feedback('select')
      choose(i)
      onPlot?.(i, grid, anchor)
    }
  }
  const read = (x: number) => chartValue(x, chart.unit)
  const [grid, showGrid] = useState(table ?? chart.view === 'table')
  useEffect(() => {
    if (focus !== undefined && Number.isInteger(focus) && focus >= 0 && focus < chart.items.length)
      choose(focus)
  }, [focus, chart.items.length])
  useEffect(() => showGrid(table ?? chart.view === 'table'), [table, chart.view])
  const ordered = chart.type === 'line'
  const Toggle = grid ? ChartNoAxesCombined : Table2
  const toggle = grid ? (ordered ? t("趋势图","Line chart") : t("条形图","Bar chart")) : t("表格","Table")
  const iconOnly = width < 215 * Math.max(1, fontScale)
  const fit = chartFit(chart, rows.map(item => item.change), width, fontScale, iconOnly ? '' : toggle)
  const changeUnit = chart.unit.trim() === '%' ? t('个百分点', 'pp') : chart.unit
  const changeLabel = t('较上项', 'Change')
  const unitBreak = width < 370 * Math.max(1, fontScale) ? '\n' : t('', ' ')
  const axis = chart.axis || (ordered ? t('时间', 'Time') : t('项目', 'Item'))
  const metric = chart.metric || t('数值', 'Value')
  const cell = { flex: 1, color: c.muted, fontSize: 12.5 }
  const header = { ...cell, textAlign: 'right' as const }
  const amount = (
    <Text style={{ fontSize: 23, color: c.text, fontWeight: '600', fontVariant: ['tabular-nums'] }}>
      {read(active.value)}
    </Text>
  )
  return (
    <View style={{ gap: 6 }} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
      <View style={[row, { gap: 10, justifyContent: 'space-between' }]}>
        <View style={{ flex: 1, gap: 3 }} accessibilityLiveRegion="polite">
          <Text style={{ fontSize: 13, color: c.muted }}>{active.label}</Text>
          {!fit.wrapHeader && amount}
        </View>
        <Pressable
          onPress={() => {
            feedback('select')
            animateLayout(reduceMotion)
            showGrid(!grid)
            onPlot?.(idx, !grid, anchor)
          }}
          accessibilityRole="button"
          accessibilityLabel={t("切换为","Switch to ") + toggle}
          hitSlop={4}
          style={({ pressed }) => [
            row,
            {
              gap: 5,
              paddingHorizontal: 12,
              paddingVertical: 9,
              minHeight: 44,
              minWidth: 44,
              justifyContent: 'center',
              borderRadius: corners.field,
              backgroundColor: c.surface,
              opacity: pressed ? 0.5 : 1,
            },
          ]}
        >
          <Toggle color={c.accent} size={15} />
          {!iconOnly && <Text style={{ color: c.accent, fontWeight: '500', fontSize: 13 }}>{toggle}</Text>}
        </Pressable>
      </View>
      {fit.wrapHeader && amount}
      {rows.length > 1 && <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12 }}>
        <View accessibilityLiveRegion="polite" style={{ flexGrow: 1, flexBasis: comparison ? '100%' : 100, gap: 3 }}>
          {comparison ? <>
            <Text style={{ color: c.muted, fontSize: 13 }}>
              {t('基准 · ', 'Baseline · ') + comparison.label + '  ' + read(comparison.value)}
            </Text>
            <Text style={{ color: c.text, fontSize: 14, fontWeight: '500', fontVariant: ['tabular-nums'] }}>
              {idx === anchor ? t('再选一项，查看差值', 'Select another item to compare') :
                t('与基准相差 ', 'Difference ') +
                chartValue(comparison.delta, comparison.points ? t('个百分点', 'pp') : chart.unit) +
                (comparison.percent ? '  (' + comparison.percent + ')' : '')}
            </Text>
          </> : <Text style={{ color: c.secondary, fontSize: 13, fontVariant: ['tabular-nums'] }}>
            {ordered ? (idx > 0 ? changeLabel + ' ' + chartValue(active.change, changeUnit) : t('首个数据点', 'First point'))
              : t('点选项目进行比较', 'Select an item to compare')}
          </Text>}
        </View>
        {idx !== anchor && <Pressable accessibilityRole="button"
          accessibilityLabel={t('将“' + active.label + '”设为基准', 'Use ' + active.label + ' as baseline')}
          onPress={() => setBaseline(idx)}
          style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.55 : 1 })}>
          <Text style={{ color: c.accent, fontSize: 14, fontWeight: '500' }}>
            {comparison ? t('改用当前项', 'Use current item') : t('设为基准', 'Set baseline')}
          </Text>
        </Pressable>}
        {comparison && <Pressable accessibilityRole="button" onPress={() => setBaseline(-1)}
          style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.55 : 1 })}>
          <Text style={{ color: c.secondary, fontSize: 14 }}>{t('取消比较', 'Clear comparison')}</Text>
        </Pressable>}
      </View>}
      {grid && (
        <View>
          {fit.stack ? (
            <Text style={{ color: c.muted, fontSize: 12.5, paddingVertical: 7 }}>
              {axis + ' · ' + metric}
            </Text>
          ) : (
            <View style={[row, { gap: 7, paddingHorizontal: 9, paddingVertical: 10 }]}>
              <Text style={cell}>{axis}</Text>
              <Text style={{ ...header, flex: 1.35 }}>
                {metric + (chart.unit ? ' (' + chart.unit + ')' : '')}
              </Text>
              {ordered && (
                <Text style={header}>
                  {changeLabel + (chart.unit.trim() === '%' ? unitBreak + t('（百分点）', '(pp)') : '')}
                </Text>
              )}
            </View>
          )}
          {rows.map((it, i) => {
            const color = it.peak ? c.accent : c.text
            const v = shape.points[i]
            return (
              <Pressable
                key={it.label}
                accessibilityRole="button"
                accessibilityLabel={[
                  it.label,
                  read(it.value),
                  ordered && i > 0 && changeLabel + ' ' + chartValue(it.change, changeUnit),
                ].filter(Boolean).join(' · ')}
                accessibilityState={{ selected: i === idx }}
                onPress={() => select(i)}
                style={({ pressed }) => [
                  !fit.stack && row,
                  {
                    gap: fit.stack ? 3 : 7,
                    minHeight: 44,
                    paddingHorizontal: 9,
                    paddingVertical: 9,
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: c.border,
                    backgroundColor: i === idx || pressed ? c.surface : 'transparent',
                  },
                ]}
              >
                <Text style={[!fit.stack && cell, { color, fontSize: 14 }]}>{it.label}</Text>
                <View style={[!fit.stack && { flex: 1.35 }, { gap: 4 }]}>
                  <Text
                    style={{
                      color,
                      textAlign: fit.stack ? 'left' : 'right',
                      fontVariant: ['tabular-nums'],
                      fontSize: 15,
                      fontWeight: '600',
                    }}
                  >
                    {fit.stack ? read(it.value) : it.value}
                  </Text>
                  <View style={{ height: 3, borderRadius: corners.pill, backgroundColor: c.border }}>
                    <View
                      style={{
                        height: 3,
                        borderRadius: corners.pill,
                        opacity: it.peak ? 1 : 0.56,
                        backgroundColor: it.value < 0 ? c.warning : c.accent,
                        left: `${Math.min(v, shape.zero) * 100}%`,
                        width: `${Math.abs(v - shape.zero) * 100}%`,
                      }}
                    />
                  </View>
                </View>
                {ordered && (!fit.stack || i > 0) && (
                  <Text
                    style={[
                      !fit.stack && header,
                      {
                        fontSize: fit.stack ? 13 : 14,
                        fontVariant: ['tabular-nums'],
                        color: it.change.startsWith('-') ? c.warning : c.muted,
                      },
                    ]}
                  >
                    {fit.stack ? changeLabel + ' ' + chartValue(it.change, changeUnit) : it.change}
                  </Text>
                )}
              </Pressable>
            )
          })}
        </View>
      )}
      {!grid && ordered && <PhoneTrend chart={chart} index={idx} select={select} available={width} />}
      {!grid &&
        !ordered &&
        chart.items.map((item, i) => {
          const v = shape.points[i],
            emphasis = idx === i
          return (
            <Pressable
              key={i}
              accessibilityRole="button"
              accessibilityState={{ selected: emphasis }}
              style={({ pressed }) => ({
                minHeight: 45,
                paddingHorizontal: 7,
                paddingVertical: 8,
                borderRadius: corners.inset,
                backgroundColor: emphasis ? c.soft : 'transparent',
                justifyContent: 'center',
                gap: 7,
                opacity: pressed ? 0.65 : 1,
              })}
              onPress={() => select(i)}
            >
              <View style={[!fit.wrapBars && row, { gap: fit.wrapBars ? 3 : 10, justifyContent: 'space-between' }]}>
                <Text
                  style={{
                    color: emphasis ? c.text : c.secondary,
                    fontWeight: emphasis ? '600' : '400',
                    fontSize: 14,
                    flex: fit.wrapBars ? undefined : 1,
                  }}
                >
                  {item.label}
                </Text>
                <Text
                  style={{
                    color: emphasis ? c.accent : c.text,
                    fontSize: 14,
                    fontVariant: ['tabular-nums'],
                    fontWeight: '600',
                    flexShrink: 1,
                  }}
                >
                  {read(item.value)}
                </Text>
              </View>
              <View style={{ height: 7, borderRadius: corners.pill, backgroundColor: c.border }}>
                <View
                  style={{
                    height: 7,
                    borderRadius: corners.pill,
                    backgroundColor: item.value < 0 ? c.warning : c.accent,
                    opacity: emphasis ? 1 : 0.58,
                    left: `${Math.min(v, shape.zero) * 100}%`,
                    width: `${Math.abs(v - shape.zero) * 100}%`,
                  }}
                />
                {shape.zero > 0 && (
                  <View
                    style={{
                      position: 'absolute',
                      left: `${shape.zero * 100}%`,
                      top: -2,
                      height: 11,
                      width: 1,
                      backgroundColor: c.muted,
                    }}
                  />
                )}
              </View>
            </Pressable>
          )
        })}
    </View>
  )
}

type Marking = { initial?: number[]; onMark?: (checked: number[]) => void }
function Steps({ list, initial, onMark }: { list: Sequence } & Marking) {
  const { c, feedback, reduceMotion, t } = useKit()
  const [marked, mark] = useState<number[]>(() => initial?.filter((n) => n >= 0 && n < list.items.length) ?? [])
  const markKey = initial?.join(',') ?? ''
  useEffect(
    () => mark(initial?.filter((n) => n >= 0 && n < list.items.length) ?? []),
    [markKey, list.items.length],
  )
  const check = list.type === 'checklist'
  const [remaining, filter] = useState(false)
  const hideDone = check && remaining && marked.length > 0 && marked.length < list.items.length
  useEffect(() => {
    if (marked.length === 0 || marked.length === list.items.length) filter(false)
  }, [marked.length, list.items.length])
  return (
    <View>
      {check && (
        <View style={[row, { gap: 10, marginBottom: 5 }]}>
          <View style={{ flex: 1, borderRadius: corners.pill, height: 4, backgroundColor: c.surface }}>
            <View
              style={{
                width: `${(marked.length / list.items.length) * 100}%`,
                borderRadius: corners.pill,
                height: 4,
                backgroundColor: c.success,
              }}
            />
          </View>
          <Text style={{ fontSize: 12, color: c.muted }}>
            {t("已勾选","Checked")} {marked.length}/{list.items.length}
          </Text>
          {marked.length > 0 && marked.length < list.items.length &&
            <Pressable accessibilityRole="button" accessibilityState={{ selected: hideDone }}
              onPress={() => {
                feedback('select')
                animateLayout(reduceMotion)
                filter(!hideDone)
              }}
              style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', flexShrink: 1, opacity: pressed ? 0.55 : 1 })}>
              <Text style={{ color: c.accent, fontSize: 13 }}>{hideDone ? t('显示全部', 'Show all') : t('只看未完成', 'Remaining only')}</Text>
            </Pressable>}
        </View>
      )}
      {list.items.map((item, i) => {
        const done = marked.includes(i)
        if (done && hideDone) return null
        const content = (
          <View style={{ flex: 1, gap: 4, paddingVertical: 10 }}>
            <Text
              selectable={!check}
              style={{
                color: done ? c.muted : c.text,
                fontSize: 15,
                lineHeight: 21,
                fontWeight: '500',
                textDecorationLine: done ? 'line-through' : 'none',
              }}
            >
              {item.label}
            </Text>
            {!!item.detail && (
              <Text selectable={!check} style={{ color: c.muted, fontSize: 13.5, lineHeight: 20 }}>
                {item.detail}
              </Text>
            )}
          </View>
        )
        return check ? (
          <Pressable
            key={i}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: done }}
            onPress={() => {
              animateLayout(reduceMotion)
              feedback('select')
              const next = done ? marked.filter((n) => n !== i) : [...marked, i]
              mark(next)
              onMark?.(next)
            }}
            style={[row, { gap: 11, minHeight: 46, alignItems: 'flex-start' }]}
          >
            <View
              style={{
                width: 20,
                height: 20,
                marginTop: 11,
                justifyContent: 'center',
                alignItems: 'center',
                borderRadius: corners.pill,
                borderWidth: 1.4,
                borderColor: done ? c.success : c.strong,
                backgroundColor: done ? c.success : c.card,
              }}
            >
              {done && (
                <RevealMotion reduce={reduceMotion}>
                  <Check color={c.card} size={14} strokeWidth={2.4} />
                </RevealMotion>
              )}
            </View>
            {content}
          </Pressable>
        ) : (
          <View key={i} style={{ flexDirection: 'row', gap: 12, minHeight: 43 }}>
            <View style={{ width: 14, alignItems: 'center' }}>
              {i !== list.items.length - 1 && (
                <View
                  style={{ position: 'absolute', top: 19, bottom: -18, width: 1, backgroundColor: c.border }}
                />
              )}
              <View
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: corners.pill,
                  marginTop: 15,
                  borderWidth: 2,
                  borderColor: c.accent,
                  backgroundColor: i === 0 ? c.accent : c.card,
                }}
              />
            </View>
            {content}
          </View>
        )
      })}
    </View>
  )
}
type RecipeSelection = { servings?: number; onServe?: (v: number) => void }

function RecipeCard({ recipe, servings, onServe }: { recipe: Recipe } & RecipeSelection) {
  const { c, feedback, reduceMotion, t } = useKit()
  const [picked, show] = useState(portion(servings) ? servings : recipe.count)
  const lift = useRef(new Animated.Value(1)).current
  useEffect(() => {
    if (portion(servings)) show(servings)
  }, [servings])
  const select = (n: number) => {
    if (!portion(n) || picked === n) return
    feedback('select')
    show(n)
    onServe?.(n)
    if (!reduceMotion) {
      lift.stopAnimation()
      lift.setValue(0.68)
      Animated.timing(lift, { toValue: 1, duration: 185, useNativeDriver: true }).start()
    }
  }
  const step = (add: number) => {
    const Icon = add < 0 ? Minus : Plus
    const disabled = !portion(picked + add)
    return (
      <Pressable
        disabled={disabled}
        accessibilityState={{ disabled }}
        accessibilityRole="button"
        accessibilityLabel={add < 0 ? t('减少一份', 'Decrease') : t('增加一份', 'Increase')}
        style={({ pressed }) => ({
          width: 44,
          height: 44,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: disabled ? 0.26 : pressed ? 0.54 : 1,
        })}
        onPress={() => select(picked + add)}
      >
        <Icon strokeWidth={2.1} size={19} color={c.accent} />
      </Pressable>
    )
  }
  return (
    <View style={{ gap: 8 }}>
      <View style={[row, { gap: 8, flexWrap: 'wrap', justifyContent: 'space-between' }]}>
        <View style={[row, { backgroundColor: c.soft, borderRadius: corners.dialog }]}>
          {step(-1)}
          <Text
            accessibilityLiveRegion="polite"
            style={{
              color: c.accent,
              minWidth: 55,
              textAlign: 'center',
              fontSize: 17,
              fontWeight: '600',
              fontVariant: ['tabular-nums'],
            }}
          >
            {picked + ' ' + recipe.unit}
          </Text>
          {step(1)}
        </View>
        <Pressable
          accessibilityRole="button"
          disabled={picked === recipe.base}
          accessibilityLabel={t('还原到', 'Reset to ') + recipe.base + recipe.unit}
          onPress={() => select(recipe.base)}
          style={({ pressed }) => [
            row,
            { gap: 5, minHeight: 44, paddingHorizontal: 4, opacity: pressed ? 0.55 : 1 },
          ]}
        >
          {picked !== recipe.base && <RotateCcw size={14} color={c.accent} />}
          <Text style={{ fontSize: 13, color: picked === recipe.base ? c.muted : c.accent }}>
            {picked === recipe.base
              ? t('原配方', 'Original')
              : t('还原', 'Reset') + ' ' + recipe.base + ' ' + recipe.unit}
          </Text>
        </Pressable>
      </View>
      <View>
        {recipe.items.map(({ label, value, unit }) => (
          <View
            key={label}
            style={[
              row,
              {
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: c.border,
                gap: 10,
                minHeight: 43,
                paddingVertical: 9,
                flexWrap: 'wrap',
                justifyContent: 'space-between',
              },
            ]}
          >
            <Text style={{ fontSize: 15, color: c.text, flexShrink: 1, lineHeight: 22 }}>{label}</Text>
            <Animated.Text
              style={{
                color: c.text,
                fontSize: 16,
                fontWeight: '600',
                lineHeight: 22,
                opacity: lift,
                fontVariant: ['tabular-nums'],
              }}
            >
              {amountFor(value, recipe.base, picked)}
              <Text style={{ fontSize: 14, fontWeight: '400', color: c.muted }}>{' ' + unit}</Text>
            </Animated.Text>
          </View>
        ))}
      </View>
    </View>
  )
}
export const VisualCard = memo(function VisualCard({
  visual,
  animate,
  heading,
  initial,
  focus,
  table,
  baseline,
  onPlot,
  onMark,
  servings,
  onServe,
}: { visual: Visual; animate: boolean; heading?: React.ReactNode } & Marking & InitialPlot & RecipeSelection) {
  const { c, reduceMotion } = useKit()
  return (
    <RevealMotion reduce={reduceMotion} animate={animate} offset={7} duration={210}>
      <View
        style={{
          borderRadius: corners.card,
          backgroundColor: c.card,
          borderColor: c.border,
          borderWidth: StyleSheet.hairlineWidth,
          paddingHorizontal: 16,
          paddingVertical: 15,
          gap: 11,
        }}
      >
        {heading ?? (
          <Text
            accessibilityRole="header"
            style={{ color: c.text, fontWeight: '600', fontSize: 16, lineHeight: 22 }}
          >
            {visual.title}
          </Text>
        )}
        {visual.type === 'recipe' ? (
          <RecipeCard recipe={visual} servings={servings} onServe={onServe} />
        ) : 'unit' in visual ? (
          <Meter chart={visual} focus={focus} table={table} baseline={baseline} onPlot={onPlot} />
        ) : (
          <Steps list={visual} initial={initial} onMark={onMark} />
        )}
      </View>
    </RevealMotion>
  )
})
