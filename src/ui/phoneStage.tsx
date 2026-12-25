import { corners } from './corners'
import { MotionPress as Pressable } from './phoneMotion'
import React, { useState } from 'react'
import { ScrollView, StyleSheet, Text, useWindowDimensions, View, type ViewProps } from 'react-native'
import { requireNativeViewManager } from 'expo-modules-core'
import { phone } from '../../modules/kivio-agent'
import { Check, ChevronDown, ChevronUp, Maximize2, Pause, Play, Square } from 'lucide-react-native'
import { LivingBot } from './botMotion'
import type { PhoneObjective, PhoneView } from '../../modules/kivio-agent'
import { useKit } from './kit'
import { animateLayout, RevealMotion } from './gestures'

const row = { flexDirection: 'row', alignItems: 'center' } as const

// The indicator represents a display lease, never a cached screenshot. Actual
// pixels stay in the native preview and out of React, history and notifications.
const NativeReview = phone
  ? requireNativeViewManager<ViewProps & { reviewOwner: string; displayKey: string; onReview: (e:{nativeEvent:{height:number;changed:boolean}}) => void }>(
      'KivioAgent', 'PhoneReview',
    )
  : null

export function ReviewSlot({owner, display, changed, show}:{owner:string;display:string;changed:()=>void;show:(id:string)=>void}) {
  React.useEffect(()=>()=>show(""),[owner,show])
  const [height,resize]=useState(0)
  if (!NativeReview) return null
  return <NativeReview
    reviewOwner={owner}
    displayKey={display}
    onReview={({nativeEvent})=>{
      show(nativeEvent.height>0?owner:"")
      resize(Math.ceil(nativeEvent.height))
      if(nativeEvent.changed) changed()
    }}
    style={{height,flexShrink:1,marginHorizontal:12,marginTop:height?6:0,marginBottom:height?4:0}}
  />
}

function GoalLine({ item, expanded }: { item: PhoneObjective; expanded: boolean }) {
  const { c, t, reduceMotion } = useKit()
  const done = item.state === 'done',
    active = item.state === 'active'
  const color = done ? c.success : active ? c.accent : c.muted
  const title = item.goal.trim() || t('打开', 'Open') + ' ' + item.app
  return (
    <View
      style={[row, { alignItems: 'flex-start', gap: 9, paddingVertical: 4 }]}
      accessible
      accessibilityLabel={
        (done ? t('已核对', 'Verified') : active ? t('执行中', 'Running') : t('待办', 'Pending')) +
        ' ' +
        item.app +
        ' ' +
        title
      }
    >
      <RevealMotion key={item.state} animate={done} reduce={reduceMotion} offset={3}>
        <View
          style={{
            marginTop: 3,
            height: 15,
            width: 15,
            borderRadius: corners.pill,
            borderColor: done ? c.success : active ? c.accent : c.strong,
            borderWidth: 1.25,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: done ? c.success : 'transparent',
          }}
        >
          {done ? (
            <Check size={10} strokeWidth={3} color={c.onAccent} />
          ) : active ? (
            <View style={{ height: 7, width: 7, borderRadius: corners.pill, backgroundColor: color }} />
          ) : null}
        </View>
      </RevealMotion>
      <Text
        numberOfLines={expanded ? undefined : 2}
        style={{ color: done ? c.secondary : c.text, flex: 1, fontSize: 14, lineHeight: 21 }}
      >
        {!!item.goal.trim() && !title.includes(item.app) && (
          <Text style={{ color: c.secondary }}>{item.app} · </Text>
        )}
        {title}
      </Text>
    </View>
  )
}

/** Keep the current step visible until the reader deliberately scrolls away.
 * The outer conversation and task controls do not move with the history. */
function StepList({ goals, cursor }: { goals: PhoneObjective[]; cursor?: number }) {
  const { reduceMotion } = useKit()
  const { height } = useWindowDimensions()
  const host = React.useRef<React.ComponentRef<typeof ScrollView>>(null)
  const reading = React.useRef(false)
  const bounds = React.useRef<{ y: number; height: number }[]>([])
  const limit = Math.max(90, Math.min(196, height * 0.24))
  const first = React.useRef(true)
  const focus = () => {
    if (cursor === undefined || reading.current || !host.current) return
    const item = bounds.current[cursor]
    if (!item) return
    host.current.scrollTo({
      y: Math.max(0, item.y - Math.max(0, (limit - item.height) / 2)),
      animated: !first.current && !reduceMotion,
    })
    first.current = false
  }
  React.useEffect(focus, [cursor, limit])
  return (
    <ScrollView
      ref={host}
      nestedScrollEnabled
      style={{ maxHeight: limit }}
      onContentSizeChange={focus}
      onScrollBeginDrag={() => { reading.current = true }}
      fadingEdgeLength={7}
    >
      {goals.map((item, i) => (
        <View key={i} onLayout={(e) => {
          bounds.current[i] = e.nativeEvent.layout
          if (i === cursor && first.current) focus()
        }}>
          <GoalLine item={item} expanded />
        </View>
      ))}
    </ScrollView>
  )
}

export function TaskChecklist({ goals, live = false }: { goals: PhoneObjective[]; live?: boolean }) {
  const { c, t, feedback, reduceMotion } = useKit()
  const [open, change] = useState(false)
  const verified = goals.filter((g) => g.state === 'done').length
  const first = goals.findIndex((g) => g.state === 'active')
  const index = first < 0 ? goals.findIndex((g) => g.state !== 'done') : first
  const lo = index < 0 ? Math.max(0, goals.length - 1) : index
  if (!live) return <StepList goals={goals} />
  const canExpand = goals.length > 1 || goals.some((g) => g.goal.length > 30)
  return (
    <View style={{ gap: 2 }}>
      <Pressable
        disabled={!canExpand}
        accessibilityRole={canExpand ? 'button' : undefined}
        accessibilityState={{ expanded: open }}
        style={[row, { gap: 7, minHeight: canExpand ? 40 : 28 }]}
        hitSlop={2}
        onPress={() => {
          feedback('select')
          animateLayout(reduceMotion)
          change((v) => !v)
        }}
      >
        <Text style={{ fontSize: 13, color: c.secondary, fontWeight: '500' }}>
          {t('任务步骤', 'Steps')}
        </Text>
        <Text
          style={{
            fontSize: 13,
            color: verified === goals.length ? c.success : c.secondary,
            fontVariant: ['tabular-nums'],
          }}
        >
          {index < 0 ? verified : index + 1}/{goals.length}
        </Text>
        {canExpand &&
          (open ? <ChevronUp size={15} color={c.muted} /> : <ChevronDown size={15} color={c.muted} />)}
      </Pressable>
      {open ? (
        <StepList goals={goals} cursor={lo} />
      ) : goals[lo] ? (
        <GoalLine item={goals[lo]} expanded={false} />
      ) : null}
    </View>
  )
}
type Device = PhoneView['device']
export function TaskStage({
  state,
  perform,
}: {
  state: Device
  perform: (kind: string, key?: string) => void
}) {
  const { c, t, feedback, reduceMotion } = useKit()
  const data = state.taskStage
  if (!data || data.key !== state.taskKey) return null
  const approval = state.taskPhase === 'permission'
  const paused = state.taskPhase === 'paused'
  const active = state.taskPhase === 'running'
  const send = (kind: string) => {
    feedback('select')
    perform(kind, data.key)
  }
  const phase = data.handoff ? t('副屏已就绪','Display ready')
    : data.choosingContact ? t('核对联系人','Check recipient')
    : approval
    ? t('等待授权', 'Awaiting approval')
    : paused
      ? data.protectedPage ? t('已隐藏预览', 'Preview hidden') : t('副屏已暂停', 'Display paused')
      : data.display === 'done'
        ? t('手机操作已结束', 'Phone actions finished')
        : !data.ready
          ? t('正在创建副屏', 'Starting display')
          : data.display === 'planning'
            ? t('正在规划', 'Planning')
            : data.display === 'opening'
              ? t('正在打开应用', 'Opening app')
              : t('独立副屏', 'Background display')
  const counts = [
    data.step > 0 ? t('已执行 ' + data.step + ' 步', data.step + ' actions') : '',
    data.reads > 0 ? t('读控件 ' + data.reads + ' 次', data.reads + ' reads') : '',
    data.images > 0 ? t('看图 ' + data.images + ' 次', data.images + ' images') : '',
  ].filter(Boolean)
  const tint = paused || approval ? c.warning : c.accent
  const steps = data.protectedPage || approval ? [] : (data.steps ?? data.goals)
  return (
    <RevealMotion animate reduce={reduceMotion} offset={9}>
      <View
        style={{
          borderRadius: corners.card,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: c.border,
          backgroundColor: c.card,
          overflow: 'hidden',
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('查看副屏与执行记录', 'View display and activity')}
          onPress={() => perform('background')}
          style={({ pressed }) => [
            row,
            {
              gap: 10,
              paddingLeft: 11,
              paddingRight: 16,
              paddingVertical: 12,
              backgroundColor: pressed ? c.softDeep : c.soft,
            },
          ]}
        >
          <LivingBot size={36} working={active} />
          <View style={{ flex: 1, gap: 3 }} accessibilityLiveRegion="polite">
            <Text numberOfLines={1} style={{ color: c.text, fontSize: 15, lineHeight: 21, fontWeight: '600' }}>
              {phase}
              {data.app ? ' · ' + data.app : ''}
            </Text>
            {(approval || paused || !steps.length) && !!data.detail && (
            <Text
              numberOfLines={approval || paused ? undefined : 2}
              style={{ color: approval ? c.text : c.secondary, fontSize: 13, lineHeight: 19 }}
            >
              {data.detail}
            </Text>
            )}
          </View>
          <View style={[row,{gap:4}]}>
            <Text style={{fontSize:13,color:c.accent,fontWeight:'500'}}>{t('查看','View')}</Text>
            <Maximize2 size={14} color={c.accent} />
          </View>
        </Pressable>
        <View style={{ paddingHorizontal: 15, paddingTop: 8, paddingBottom: 5 }}>
          {!!steps.length && <TaskChecklist key={data.key} goals={steps} live />}
          <View style={[row, { marginTop: 4, gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }]}>
            {!approval && (
              <Text style={{ flex: 1, color: c.muted, fontSize: 12, lineHeight: 18 }} numberOfLines={2}>
                {counts.join(' · ')}
              </Text>
            )}
            {approval && (
              <Pressable
                accessibilityRole="button"
                onPress={() => send('rememberTask')}
                style={{ padding: 10 }}
              >
                <Text style={{ fontSize: 14, color: c.text }}>
                  {t('始终允许此模型', 'Always allow this model')}
                </Text>
              </Pressable>
            )}
            {approval ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => send('allowTask')}
                style={{
                  paddingHorizontal: 13,
                  paddingVertical: 10,
                  borderRadius: corners.field,
                  backgroundColor: c.accent,
                }}
              >
                <Text style={{ fontSize: 14, color: c.onAccent }}>{t('允许本次', 'Allow once')}</Text>
              </Pressable>
            ) : (
              data.ready && !data.handoff && !data.choosingContact && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    paused ? (data.protectedPage ? t('重新检查页面', 'Recheck page') : t('继续手机任务', 'Resume phone task')) : t('暂停手机任务', 'Pause phone task')
                  }
                  onPress={() => send(paused ? 'resumeTask' : 'pauseTask')}
                  style={({ pressed }) => [
                    row,
                    { minHeight: 44, gap: 4, paddingHorizontal: 9, opacity: pressed ? 0.55 : 1 },
                  ]}
                >
                  {paused ? <Play color={tint} size={15} /> : <Pause color={tint} size={15} />}
                  <Text style={{ fontSize: 14, color: tint, fontWeight: '500' }}>
                    {paused ? (data.protectedPage ? t('重试', 'Retry') : t('继续', 'Resume')) : t('暂停', 'Pause')}
                  </Text>
                </Pressable>
              )
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('停止手机任务', 'Stop phone task')}
              onPress={() => send('stopTask')}
              style={({ pressed }) => [
                row,
                { minHeight: 44, gap: 4, paddingLeft: 10, opacity: pressed ? 0.55 : 1 },
              ]}
            >
              <Square size={12} fill={c.danger} color={c.danger} />
              <Text style={{ fontSize: 14, color: c.danger }}>{data.handoff ? t('关闭', 'Close') : t('停止', 'Stop')}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </RevealMotion>
  )
}
