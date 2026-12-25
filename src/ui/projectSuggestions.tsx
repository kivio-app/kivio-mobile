import { corners } from './corners'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ActivityIndicator, AppState, Platform, View, Text, StyleSheet } from 'react-native'
import { ArrowUpLeft, ChevronRight, History, RefreshCw, Sparkles, X } from 'lucide-react-native'
import { MotionPress } from './pressMotion'
import { RevealMotion, useKit } from './kit'
import { bindBrief, clearBriefs, loadStarters, type Binding } from './briefService'
import { type Brief, type ProjectSeed } from './projectBrief'
import { starterList, type StarterSeed } from './starterPrompts'
import { useAppActive } from './motionClock'
import { currentStarterCopy } from './starterMotion'

type Show = {
  source: string
  revision?: string
  request?: string
  input: string
  binding: Binding
  copy?: Brief
  phase: 'offer' | 'working' | 'later' | 'done'
}

function useForeground(enabled: boolean) {
  const active = useAppActive(enabled)
  const [focused, focus] = useState(true)
  useEffect(() => {
    if (!enabled || Platform.OS !== 'android') return
    focus(true)
    const blur = AppState.addEventListener('blur', () => focus(false))
    const resume = AppState.addEventListener('focus', () => focus(true))
    return () => {
      blur.remove()
      resume.remove()
    }
  }, [enabled])
  return active && focused && AppState.currentState === 'active'
}

export function useStarterPrompts(seed?: StarterSeed, paused = false) {
  const { preferencesReady } = useKit()
  const active = useForeground(!!seed && preferencesReady)
  const [result, show] = useState<{ key: string; input: string; prompts: string[] }>()
  const key = active ? seed?.request?.key : undefined
  const input = active ? seed?.request?.input : undefined
  const resolved = currentStarterCopy(result, key, input)
  // A drawer or IME may cover the card without invalidating its scope.
  // Keep finished copy, but cancel pending timers before another frame.
  useEffect(() => {
    if (!resolved) show(undefined)
  }, [key, input, resolved])
  useLayoutEffect(() => {
    if (paused || resolved || !key || !input) return
    let live = true
    const timer = setTimeout(() => {
      void loadStarters(key, input, () => live).then((prompts) => {
        if (live && prompts && AppState.currentState === 'active') show({ key, input, prompts })
      }).catch(() => {})
    }, 650)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [key, input, paused, resolved])
  if (!active || !seed) return
  return starterList(seed, resolved)
}

export function StarterList({ prompts, fill, compact }: {
  prompts: string[]
  fill: (text: string) => void
  compact?: boolean
}) {
  const { c, t, feedback } = useKit()
  return (
    <View style={[ui.card, { marginVertical: 0, backgroundColor: c.card, borderColor: c.border }]}>
      {prompts.map((text, index) => (
        <MotionPress
          key={text}
          accessibilityRole="button"
          accessibilityLabel={text}
          accessibilityHint={t('填入草稿，发送前可以修改', 'Add to draft for review')}
          onPress={() => {
            if (AppState.currentState !== 'active') return
            feedback('select')
            fill(text)
          }}
          style={({ pressed }) => [
            ui.action,
            {
              minHeight: compact ? 44 : 48, paddingVertical: compact ? 9 : 12, gap: 12,
              borderTopColor: c.border, borderTopWidth: index ? StyleSheet.hairlineWidth : 0,
              backgroundColor: pressed ? c.softDeep : undefined,
            },
          ]}
        >
          <Text style={{ flex: 1, color: c.text, fontSize: 14, lineHeight: 20 }}>{text}</Text>
          <ArrowUpLeft size={16} color={c.secondary} />
        </MotionPress>
      ))}
    </View>
  )
}

// A loading list, hidden tab or keyboard transition never starts a request.
// Explicit consent is scoped to one project, on one host, for one model.
function useBrief(seed: ProjectSeed | undefined, cachedOnly: boolean, foreground: boolean, paused = false) {
  const { settings, change, preferencesReady, feedback, notice, t } = useKit()
  const [state, show] = useState<Show>()
  const [trigger, refresh] = useState(0)
  const force = useRef('')
  const source = seed?.scope
  const input = seed?.input
  const revision = seed?.phone?.revision
  const request = seed?.phone?.request
  const grants = settings.briefGrants
  // A tap on a phone project applies to that visible card only. Do not
  // reuse it as a manual refresh after switching projects or locking.
  useLayoutEffect(() => () => {
    force.current = ''
  }, [revision, request, source, foreground, paused])
  useLayoutEffect(() => {
    if (!preferencesReady || !foreground || !source || !input || (cachedOnly && !grants?.length)) {
      show(undefined)
      return
    }
    if (paused) {
      show(old => old?.source === source && old.input === input && old.revision === revision && old.request === request ? old : undefined)
      return
    }
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const run = async () => {
      const binding = await bindBrief({ scope: source, input }, revision, request)
      if (!live) return
      if (!binding) {
        show(undefined)
        return
      }
      const base = { binding, input, source, revision, request }
      if (!grants?.includes(binding.scope)) {
        show(!cachedOnly ? { ...base, phase: 'offer' } : undefined)
        return
      }
      const manual = force.current === binding.scope
      const copy = manual ? undefined : await binding.peek()
      if (!live) return
      if (copy) {
        show({ ...base, copy, phase: 'done' })
        return
      }
      if (cachedOnly) {
        show(undefined)
        return
      }
      if (!manual && binding.issue()) {
        show({ ...base, phase: 'later' })
        return
      }
      show({ ...base, phase: 'working' })
      timer = setTimeout(
        () => {
          if (!live) return
          force.current = ''
          void binding
            .produce(() => live, manual)
            .then((result) => {
              if (live) show({ ...base, phase: result ? 'done' : 'later', copy: result })
            })
            .catch(() => {
              if (live) show({ ...base, phase: 'later' })
            })
        },
        manual ? 0 : 1350,
      )
    }
    void run().catch(() => {
      if (live) show(undefined)
    })
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [grants, preferencesReady, foreground, source, input, revision, request, cachedOnly, trigger, paused])
  if (!state || state.source !== source || state.input !== input || state.revision !== revision || state.request !== request || !foreground || !preferencesReady) return
  const { scope } = state.binding
  const allowed = !!grants?.includes(scope)
  if (!allowed && state.phase !== 'offer') return
  const activate = () => {
    if (paused || cachedOnly || state.phase === 'working' || AppState.currentState !== 'active') return
    feedback('select')
    force.current = scope
    if (!allowed) change({ briefGrants: [scope, ...(grants || [])].slice(0, 32) })
    refresh((n) => n + 1)
  }
  const disable = () => {
    if (paused || AppState.currentState !== 'active') return
    feedback('select')
    force.current = ''
    change({ briefGrants: grants?.filter((k) => k !== scope) })
    show({ ...state, copy: undefined, phase: 'offer' })
    void state.binding.forget().catch(() =>
      notice(t('已关闭此项目建议，缓存清理失败', 'Suggestions disabled. Could not clear this project’s cache.')))
  }
  return { ...state, activate, disable, allowed }
}

export function ClearBriefs() {
  const { settings, change, notice, t, c, feedback } = useKit()
  const [retry, setRetry] = useState(false)
  if (!settings.briefGrants?.length && !retry) return null
  return (
    <MotionPress
      accessibilityRole="button"
      style={({ pressed }) => ({ paddingVertical: 14, paddingHorizontal: 10, opacity: pressed ? 0.6 : 1 })}
      onPress={() => {
        feedback('select')
        change({ briefGrants: [] })
        void clearBriefs().then(
          () => {
            setRetry(false)
            notice(t('已关闭项目建议并清空缓存', 'Disabled project suggestions and cleared the cache'))
          },
          () => {
            setRetry(true)
            notice(
              t('建议已关闭，缓存清理失败，请重试', 'Suggestions are off. Please retry clearing the cache.'),
            )
          },
        )
      }}
    >
      <Text style={{ fontWeight: '500', color: c.accent, fontSize: 14 }}>
        {retry
          ? t('重新清空缓存', 'Retry clearing the cache')
          : t('关闭所有项目建议并清空缓存', 'Disable all project suggestions and clear cache')}
      </Text>
    </MotionPress>
  )
}

// The workspace title reuses exactly the copy from the project. It never
// initiates generation when browsing a computer or expanding the sidebar.
export function ProjectSummary({ seed }: { seed: ProjectSeed }) {
  const foreground = useForeground(true)
  const current = useBrief(seed, true, foreground)
  const { c } = useKit()
  if (!current?.copy) return null
  return (
    <View style={ui.summary}>
      <Sparkles size={15} color={c.accent} />
      <Text numberOfLines={2} style={[ui.sub, { color: c.secondary, flex: 1 }]}>
        {current.copy.summary}
      </Text>
    </View>
  )
}

export function ProjectSuggestions({
  seed,
  fill,
  children,
  compact = false,
}: {
  seed?: ProjectSeed
  fill: (text: string) => void
  children?: ReactNode
  compact?: boolean
}) {
  return useProjectCard(seed, fill, compact, children) ?? <>{children}</>
}

// These links never enter the model payload. They keep the project useful
// when a service is offline, unavailable or has not been configured.
function SavedTopics({ links, resume }: {
  links: NonNullable<ProjectSeed['links']>
  resume: (id: string) => void
}) {
  const { c, t } = useKit()
  return (
    <View style={[ui.card, { borderColor: c.glassBorder, backgroundColor: c.surface, marginVertical: 4 }]}>
      {links.map(({ id, title }, i) => (
        <MotionPress
          key={id}
          accessibilityRole="button"
          accessibilityLabel={t('继续对话', 'Continue chat') + ' · ' + title}
          onPress={() => { if (AppState.currentState === 'active') resume(id) }}
          style={({ pressed }) => [
            ui.action,
            {
              minHeight: 45,
              paddingVertical: 9,
              borderTopColor: c.border,
              borderTopWidth: i ? StyleSheet.hairlineWidth : 0,
              backgroundColor: pressed ? c.hover : undefined,
            },
          ]}
        >
          <History size={16} color={c.secondary} />
          <Text style={{ flex: 1, color: c.text, fontSize: 14 }} numberOfLines={1}>
            {title}
          </Text>
          <ChevronRight size={16} color={c.secondary} />
        </MotionPress>
      ))}
    </View>
  )
}

export function useProjectCard(
  seed: ProjectSeed | undefined,
  fill: ((text: string) => void) | undefined,
  compact = false,
  children?: ReactNode,
  resume?: (id: string) => void,
  paused = false,
) {
  const { t, c, feedback, reduceMotion, preferencesReady } = useKit()
  const foreground = useForeground(!!seed && preferencesReady)
  const current = useBrief(seed, false, foreground, paused)
  // Existing chats can fill empty space while waiting or when fewer than
  // three questions are useful. Keep them separate from editable prompts.
  const phone = foreground ? seed?.phone : undefined
  const links = seed?.links?.slice(0, phone ? 1 : 3 - (current?.copy?.actions.length ?? 0))
  const recent = foreground && links?.length && resume ? <SavedTopics links={links} resume={resume} /> : null
  const personal = phone && fill ? <StarterList prompts={starterList(phone, current?.copy?.actions)} fill={fill} compact={compact}/> : null
  if (!current || !fill) return personal ? <>{personal}{recent}</> : recent
  const { copy, binding, phase, activate, allowed, disable } = current
  const working = phase === 'working'
  const offered = phase === 'offer'
  const Mark = phase === 'later' ? RefreshCw : Sparkles
  const model = binding.model
  const issue = binding.issue()
  const unavailable =
    issue === 'auth'
      ? t('请检查模型密钥或权限', 'Check the model key or access')
      : issue === 'model'
        ? t('请检查服务地址和模型', 'Check the server and model')
        : issue === 'limit'
          ? t('模型限流或额度不足', 'Rate limit or quota reached')
          : issue === 'service'
            ? t('模型服务暂时不可用', 'Model service unavailable')
            : issue === 'timeout'
              ? t('等待模型回复超时', 'Model timed out')
              : issue === 'network'
                ? t('暂时无法连接模型', 'Unable to reach the model')
                : phone ? t('可手动刷新项目建议', 'Refresh project suggestions manually') : t('暂时没有建议', 'No suggestions yet')
  const label = offered
    ? t('开启项目建议', 'Enable project suggestions')
    : working
      ? t('正在整理近期进展', 'Reading recent activity')
      : unavailable
  return (
    <>
      <RevealMotion reduce={reduceMotion} offset={4} duration={155}>
        <View
          style={[
            ui.card,
            { borderColor: c.glassBorder, backgroundColor: c.surface },
            compact && { marginVertical: 3 },
          ]}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <MotionPress
              accessibilityRole={copy || working ? 'text' : 'button'}
              disabled={!!copy || working}
              accessibilityLabel={copy?.summary}
              onPress={activate}
              style={({ pressed }) => [
                ui.heading,
                { opacity: pressed ? 0.68 : 1 },
                compact && { paddingVertical: 7 },
              ]}
            >
              {working ? (
                <ActivityIndicator size="small" color={c.accent} />
              ) : (
                <Mark size={17} color={c.accent} strokeWidth={1.85} />
              )}
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={[ui.label, { color: c.text }]} numberOfLines={copy ? 3 : 2}>
                  {copy?.summary || label}
                </Text>
                {offered && (
                  <Text style={[ui.sub, { color: c.secondary }]}>
                    {t(
                      phone ? `用 ${model} 根据常用任务类型补充建议，不发送对话标题` : `用 ${model} 根据项目名、近期摘要和待办自动更新`,
                      phone ? `Use ${model} with task categories only. Chat titles stay on this device.` : `Use ${model} to refresh from the project name, recent summaries and tasks.`,
                    )}
                  </Text>
                )}
              </View>
              {phase === 'later' && (
                <Text style={{ color: c.accent, fontWeight: '500', fontSize: 13 }}>{phone ? t('刷新', 'Refresh') : t('重试', 'Retry')}</Text>
              )}
            </MotionPress>
            {allowed && (
              <MotionPress
                accessibilityRole="button"
                accessibilityLabel={t('关闭此项目建议', 'Disable suggestions for this project')}
                onPress={disable}
                style={({ pressed }) => [ui.close, { opacity: pressed ? 0.5 : 1 }]}
              >
                <X size={16} color={c.secondary} />
              </MotionPress>
            )}
          </View>
          {!phone && copy?.actions.map((text) => (
            <MotionPress
              key={text}
              accessibilityRole="button"
              accessibilityLabel={text}
              accessibilityHint={t('先填入草稿，不会自动发送', 'Insert into the draft without sending')}
              onPress={() => {
                if (AppState.currentState !== 'active') return
                feedback('select')
                fill(text)
              }}
              style={({ pressed }) => [
                ui.action,
                { borderTopColor: c.border, backgroundColor: pressed ? c.hover : undefined },
                compact && { minHeight: 44, paddingVertical: 8, paddingHorizontal: 11 },
              ]}
            >
              <Text style={{ flex: 1, color: c.text, fontSize: compact ? 14 : 15, lineHeight: compact ? 20 : 21 }}>
                {text}
              </Text>
              <ArrowUpLeft size={17} color={c.accent} />
            </MotionPress>
          ))}
        </View>
      </RevealMotion>
      {personal}
      {!copy && children ? children : recent}
    </>
  )
}

const ui = StyleSheet.create({
  card: {
    marginVertical: 8,
    borderRadius: corners.card,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    borderCurve: 'continuous',
  },
  heading: {
    minHeight: 48,
    flex: 1,
    paddingHorizontal: 13,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  summary: { paddingHorizontal: 9, paddingBottom: 13, flexDirection: 'row', alignItems: 'center', gap: 8 },
  label: { fontWeight: '600', fontSize: 14, lineHeight: 20 },
  sub: { fontSize: 12.5, lineHeight: 18 },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 48,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
})
