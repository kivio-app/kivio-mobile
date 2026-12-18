// Human-in-the-loop interaction cards:
// - ApprovalCard: tool approval & session consent with 1-tap Approve / Deny and submit lock
// - QuestionCard: structured `ask_user` multi-question card with single/multi-select,
//   optional recommended badge, min/max validation via `canAnswer`, custom/secret free-text `Input`
import { Scroll, Text, View, computed, linkedSignal } from 'nsh'
import { Button, Input } from 'nsh/base'
import type { Answers, Pending } from '../../src/core/types'
import { canAnswer, choiceBounds, currentPalette, safeHaptic, tr } from './utils'

// ---------------------------------------------------------------------------
// ApprovalCard
// ---------------------------------------------------------------------------

export interface ApprovalCardProps {
  pending: Pending
  cwd?: string
  hostLabel?: string
  busy?: boolean
  disabled?: boolean
  zh?: boolean
  testID?: string
  onAnswer: (approved: boolean) => void | Promise<void>
}

export function ApprovalCard(props: ApprovalCardProps) {
  const c = () => currentPalette()
  const locked = linkedSignal(() => {
    const _id = props.pending.interactionId
    return false
  })
  const submitting = linkedSignal(() => {
    const _id = props.pending.interactionId
    return false
  })
  const decision = linkedSignal<boolean | null>(() => {
    const _id = props.pending.interactionId
    return null
  })
  const errorText = linkedSignal(() => {
    const _id = props.pending.interactionId
    return ''
  })

  const canAct = computed(
    () => !props.disabled && !props.busy && !locked() && !submitting(),
  )

  const handleDecision = async (approved: boolean) => {
    if (!canAct()) return
    decision.set(approved)
    submitting.set(true)
    errorText.set('')
    safeHaptic(approved ? 'success' : 'warning')
    try {
      await props.onAnswer(approved)
      locked.set(true)
    } catch (err) {
      errorText.set(err instanceof Error ? err.message : String(err))
      decision.set(null)
    } finally {
      submitting.set(false)
    }
  }

  const originText = computed(() =>
    [props.hostLabel, props.pending.source, props.pending.serverId].filter(Boolean).join(' · '),
  )

  const scopeHint = computed(() =>
    props.pending.kind === 'consent'
      ? tr(props.zh, '仅本轮生效', 'This turn only')
      : tr(props.zh, '仅本次调用生效', 'One call only'),
  )

  return (
    <View
      testID={props.testID ?? `approval-card-${props.pending.interactionId}`}
      style={{
        marginHorizontal: 12,
        marginVertical: 6,
        borderRadius: 20,
        backgroundColor: c().card,
        borderWidth: 1,
        borderColor: c().border,
        overflow: 'hidden',
      }}
    >
      {/* Header */}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderBottomWidth: 1,
          borderColor: c().border,
        }}
      >
        <View
          style={{
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderRadius: 999,
            backgroundColor: c().warningSoft,
          }}
        >
          <Text style={{ fontSize: 12, fontWeight: '600', color: c().warning }}>
            🛡 {tr(props.zh, '待你批准执行', 'Approval required')}
          </Text>
        </View>
        <If when={Boolean(props.pending.sensitivity)}>
          <View
            style={{
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderRadius: 999,
              backgroundColor: c().dangerSoft,
            }}
          >
            <Text style={{ fontSize: 11.5, fontWeight: '600', color: c().danger }}>
              {props.pending.sensitivity}
            </Text>
          </View>
        </If>
      </View>

      {/* Body */}
      <View selectable style={{ padding: 16, gap: 10 }}>
        <If when={Boolean(errorText())}>
          <View style={{ padding: 10, borderRadius: 10, backgroundColor: c().dangerSoft }}>
            <Text style={{ fontSize: 13, color: c().danger }}>{errorText()}</Text>
          </View>
        </If>

        <If when={Boolean(props.pending.title)}>
          <Text style={{ fontSize: 15.5, lineHeight: 22, fontWeight: '600', color: c().text }}>
            {props.pending.title}
          </Text>
        </If>

        <If when={Boolean(props.pending.target || props.pending.details || props.cwd)}>
          <View
            style={{
              padding: 12,
              borderRadius: 12,
              backgroundColor: c().surface,
              borderWidth: 1,
              borderColor: c().border,
              gap: 6,
            }}
          >
            <If when={Boolean(props.pending.target)}>
              <Text style={{ fontSize: 13, lineHeight: 19, fontWeight: '600', color: c().text }}>
                {props.pending.target}
              </Text>
            </If>
            <If when={Boolean(props.pending.details)}>
              <Text style={{ fontSize: 12.5, lineHeight: 18, color: c().secondary }}>
                {props.pending.details}
              </Text>
            </If>
            <If when={Boolean(props.cwd)}>
              <Text style={{ fontSize: 11.5, color: c().muted }}>
                {props.cwd}
              </Text>
            </If>
          </View>
        </If>

        <Text style={{ fontSize: 12.5, color: c().muted }}>
          {[originText(), scopeHint()].filter(Boolean).join(' · ')}
        </Text>
      </View>

      {/* Footer Actions */}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          paddingHorizontal: 14,
          paddingVertical: 11,
          borderTopWidth: 1,
          borderColor: c().border,
        }}
      >
        <If
          when={locked()}
          else={
            <>
              <Button
                testID={props.testID ? `${props.testID}-deny` : `approval-deny-${props.pending.interactionId}`}
                accessibilityLabel={tr(props.zh, '拒绝', 'Deny')}
                disabled={!canAct()}
                busy={submitting() && decision() === false}
                onPress={() => void handleDecision(false)}
                style={{
                  flex: 1,
                  minHeight: 42,
                  borderRadius: 999,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: c().dangerSoft,
                  borderWidth: 1,
                  borderColor: c().danger,
                  opacity: canAct() ? 1 : 0.5,
                }}
              >
                <Text style={{ fontSize: 14.5, fontWeight: '600', color: c().danger }}>
                  {tr(props.zh, '拒绝', 'Deny')}
                </Text>
              </Button>
              <Button
                testID={props.testID ? `${props.testID}-approve` : `approval-approve-${props.pending.interactionId}`}
                accessibilityLabel={tr(props.zh, '允许', 'Approve')}
                disabled={!canAct()}
                busy={submitting() && decision() === true}
                onPress={() => void handleDecision(true)}
                style={{
                  flex: 1.35,
                  minHeight: 42,
                  borderRadius: 999,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: c().prominent,
                  opacity: canAct() ? 1 : 0.5,
                }}
              >
                <Text style={{ fontSize: 14.5, fontWeight: '600', color: c().onProminent }}>
                  {tr(props.zh, '允许', 'Approve')}
                </Text>
              </Button>
            </>
          }
        >
          <View
            testID={props.testID ? `${props.testID}-locked` : undefined}
            style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}
          >
            <Text style={{ fontSize: 14, fontWeight: '700', color: decision() ? c().success : c().danger }}>
              {decision() ? '✓' : '✕'}
            </Text>
            <Text style={{ fontSize: 13.5, fontWeight: '500', color: c().secondary }}>
              {decision()
                ? tr(props.zh, '已批准，等待电脑确认', 'Approved · Awaiting confirmation')
                : tr(props.zh, '已拒绝，等待电脑确认', 'Denied · Awaiting confirmation')}
            </Text>
          </View>
        </If>
      </View>
    </View>
  )
}

// ---------------------------------------------------------------------------
// QuestionCard
// ---------------------------------------------------------------------------

export interface QuestionCardProps {
  pending: Pending
  hostLabel?: string
  busy?: boolean
  disabled?: boolean
  zh?: boolean
  testID?: string
  onAnswer: (answers: Answers) => void | Promise<void>
}

function buildInitialAnswers(pending: Pending): { answers: Answers; customOpen: Set<string> } {
  const qs = pending.questions ?? []
  const answers: Answers = {}
  const customOpen = new Set<string>()
  for (const q of qs) {
    answers[q.id] = {
      selectedOptionIds: [],
      customText: q.isSecret ? undefined : q.defaultValue,
    }
    if (!q.isSecret && q.defaultValue !== undefined) {
      customOpen.add(q.id)
    }
  }
  return { answers, customOpen }
}

function isRecommendedOption(label: string, description?: string | null): boolean {
  const text = `${label} ${description ?? ''}`.toLowerCase()
  return text.includes('recommended') || text.includes('推荐')
}

export function QuestionCard(props: QuestionCardProps) {
  const c = () => currentPalette()
  const answers = linkedSignal<Answers>(() => {
    const _id = props.pending.interactionId
    return buildInitialAnswers(props.pending).answers
  })
  const customOpen = linkedSignal<Set<string>>(() => {
    const _id = props.pending.interactionId
    return buildInitialAnswers(props.pending).customOpen
  })
  const locked = linkedSignal(() => {
    const _id = props.pending.interactionId
    return false
  })
  const submitting = linkedSignal(() => {
    const _id = props.pending.interactionId
    return false
  })
  const errorText = linkedSignal(() => {
    const _id = props.pending.interactionId
    return ''
  })

  const questions = computed(() => props.pending.questions ?? [])

  const incompleteCount = computed(() => {
    const curAnswers = answers()
    const curCustom = customOpen()
    return questions().filter((q) => {
      const ans = curAnswers[q.id]
      if (!q.isSecret && q.allowCustom && q.options.length > 0 && curCustom.has(q.id) && !ans?.customText?.trim()) {
        return true
      }
      return !canAnswer(q, ans)
    }).length
  })

  const allowed = computed(() => !props.disabled && !props.busy && !locked() && !submitting())
  const canSubmit = computed(() => allowed() && questions().length > 0 && incompleteCount() === 0)

  const toggleOption = (qId: string, optionId: string, allowMultiple: boolean, max?: number) => {
    if (!allowed()) return
    safeHaptic('selection')
    errorText.set('')
    answers.update((prev) => {
      const current = prev[qId] ?? { selectedOptionIds: [] }
      const selected = current.selectedOptionIds ?? []
      const exists = selected.includes(optionId)
      if (!exists && max !== undefined && selected.length >= max) return prev
      const nextSelected = exists
        ? selected.filter((x) => x !== optionId)
        : allowMultiple
          ? [...selected, optionId]
          : [optionId]
      return {
        ...prev,
        [qId]: {
          selectedOptionIds: nextSelected,
          customText: allowMultiple ? current.customText : undefined,
        },
      }
    })
    if (!allowMultiple) {
      customOpen.update((set) => {
        if (!set.has(qId)) return set
        const next = new Set(set)
        next.delete(qId)
        return next
      })
    }
  }

  const toggleOther = (qId: string, allowMultiple: boolean) => {
    if (!allowed()) return
    safeHaptic('selection')
    const wasOpen = customOpen().has(qId)
    customOpen.update((set) => {
      const next = new Set(set)
      if (wasOpen) next.delete(qId)
      else next.add(qId)
      return next
    })
    answers.update((prev) => {
      const current = prev[qId] ?? { selectedOptionIds: [] }
      return {
        ...prev,
        [qId]: {
          selectedOptionIds: allowMultiple ? current.selectedOptionIds : [],
          customText: wasOpen ? undefined : current.customText ?? '',
        },
      }
    })
  }

  const setCustomText = (qId: string, value: string, allowMultiple: boolean) => {
    errorText.set('')
    answers.update((prev) => {
      const current = prev[qId] ?? { selectedOptionIds: [] }
      return {
        ...prev,
        [qId]: {
          selectedOptionIds: allowMultiple ? current.selectedOptionIds : [],
          customText: value,
        },
      }
    })
  }

  const handleSubmit = async () => {
    if (!canSubmit()) return
    submitting.set(true)
    errorText.set('')
    safeHaptic('success')
    try {
      await props.onAnswer(answers())
      locked.set(true)
    } catch (err) {
      errorText.set(err instanceof Error ? err.message : String(err))
    } finally {
      submitting.set(false)
    }
  }

  const showTopTitle = computed(
    () => Boolean(props.pending.title) && !(questions().length === 1 && questions()[0]?.prompt === props.pending.title),
  )

  return (
    <View
      testID={props.testID ?? `question-card-${props.pending.interactionId}`}
      style={{
        marginHorizontal: 12,
        marginVertical: 6,
        borderRadius: 20,
        backgroundColor: c().card,
        borderWidth: 1,
        borderColor: c().border,
        overflow: 'hidden',
      }}
    >
      {/* Header */}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderBottomWidth: 1,
          borderColor: c().border,
        }}
      >
        <View
          style={{
            paddingHorizontal: 9,
            paddingVertical: 3,
            borderRadius: 999,
            backgroundColor: c().indigoSoft,
          }}
        >
          <Text style={{ fontSize: 12, fontWeight: '600', color: c().indigo }}>
            ? {tr(props.zh, '需要你回答', 'Needs your answer')}
          </Text>
        </View>
        <If when={questions().length > 1}>
          <Text style={{ fontSize: 12, color: c().muted }}>
            {incompleteCount() > 0
              ? tr(props.zh, `还需 ${incompleteCount()} 题`, `${incompleteCount()} left`)
              : tr(props.zh, '已就绪', 'Ready')}
          </Text>
        </If>
      </View>

      {/* Questions body */}
      <Scroll style={{ maxHeight: 420 }} contentStyle={{ padding: 16, gap: 16 }}>
        <If when={Boolean(errorText())}>
          <View style={{ padding: 10, borderRadius: 10, backgroundColor: c().dangerSoft }}>
            <Text style={{ fontSize: 13, color: c().danger }}>{errorText()}</Text>
          </View>
        </If>

        <If when={showTopTitle()}>
          <Text style={{ fontSize: 15.5, lineHeight: 22, fontWeight: '600', color: c().text }}>
            {props.pending.title}
          </Text>
        </If>

        <Each of={questions()} key={(q) => q.id}>
          {(q) => {
            const bounds = () => choiceBounds(q())
            const currentAns = () => answers()[q().id]
            const selectedIds = () => currentAns()?.selectedOptionIds ?? []
            const atLimit = () => {
              const m = bounds().max
              return m !== undefined && selectedIds().length >= m
            }
            const canChooseOther = () => !q().isSecret && q().allowCustom && q().options.length > 0
            const otherSelected = () => customOpen().has(q().id)
            const showInput = () =>
              Boolean(
                q().isSecret ||
                  (canChooseOther()
                    ? otherSelected()
                    : q().allowCustom || (!q().options.length && q().valueSchema?.type === 'string')),
              )

            return (
              <View style={{ gap: 10 }}>
                <Text style={{ fontSize: 15, lineHeight: 21, fontWeight: '600', color: c().text }}>
                  {q().prompt}
                </Text>

                <If when={Boolean(q().allowMultiple || q().required === false || q().isSecret)}>
                  <Text style={{ fontSize: 12, color: c().muted }}>
                    {[
                      q().required === false ? tr(props.zh, '可跳过', 'Optional') : '',
                      q().allowMultiple
                        ? tr(props.zh, `已选 ${selectedIds().length} 项`, `${selectedIds().length} selected`)
                        : '',
                      bounds().min !== undefined && bounds().min! > 0
                        ? tr(props.zh, `至少 ${bounds().min} 项`, `Min ${bounds().min}`)
                        : '',
                      bounds().max !== undefined
                        ? tr(props.zh, `最多 ${bounds().max} 项`, `Max ${bounds().max}`)
                        : '',
                      q().isSecret
                        ? tr(props.zh, '凭据不会保存到本地草稿', 'Secret · Not saved as draft')
                        : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </If>

                <If when={q().options.length > 0}>
                  <View
                    style={{
                      padding: 4,
                      borderRadius: 14,
                      backgroundColor: c().surface,
                      borderWidth: 1,
                      borderColor: c().border,
                      gap: 4,
                    }}
                  >
                    <Each of={q().options} key={(opt) => opt.id}>
                      {(opt) => {
                        const isSelected = () => selectedIds().includes(opt().id)
                        const isDisabled = () => !allowed() || (!isSelected() && atLimit())
                        const recommended = () => isRecommendedOption(opt().label, opt().description)
                        return (
                          <Button
                            testID={
                              props.testID
                                ? `${props.testID}-opt-${q().id}-${opt().id}`
                                : `question-opt-${q().id}-${opt().id}`
                            }
                            accessibilityLabel={opt().label}
                            selected={isSelected()}
                            disabled={isDisabled()}
                            onPress={() => toggleOption(q().id, opt().id, q().allowMultiple, bounds().max)}
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 11,
                              minHeight: 42,
                              paddingHorizontal: 12,
                              paddingVertical: 9,
                              borderRadius: 10,
                              backgroundColor: isSelected() ? c().soft : 'transparent',
                              borderWidth: 1,
                              borderColor: isSelected() ? c().softLine : 'transparent',
                              opacity: isDisabled() ? 0.5 : 1,
                            }}
                          >
                            <View
                              style={{
                                width: 18,
                                height: 18,
                                borderRadius: q().allowMultiple ? 5 : 9,
                                borderWidth: 1.5,
                                alignItems: 'center',
                                justifyContent: 'center',
                                borderColor: isSelected() ? c().prominent : c().strong,
                                backgroundColor: isSelected() ? c().prominent : 'transparent',
                              }}
                            >
                              <If when={isSelected()}>
                                <Text style={{ fontSize: 11, fontWeight: '700', color: c().onProminent }}>
                                  {q().allowMultiple ? '✓' : '•'}
                                </Text>
                              </If>
                            </View>
                            <View style={{ flex: 1, gap: 2 }}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <Text
                                  style={{
                                    fontSize: 14.5,
                                    lineHeight: 20,
                                    fontWeight: isSelected() ? '600' : '500',
                                    color: c().text,
                                  }}
                                >
                                  {opt().label}
                                </Text>
                                <If when={recommended()}>
                                  <View
                                    style={{
                                      paddingHorizontal: 6,
                                      paddingVertical: 1,
                                      borderRadius: 999,
                                      backgroundColor: c().successSoft,
                                    }}
                                  >
                                    <Text style={{ fontSize: 11, fontWeight: '600', color: c().success }}>
                                      {tr(props.zh, '推荐', 'Recommended')}
                                    </Text>
                                  </View>
                                </If>
                              </View>
                              <If when={Boolean(opt().description)}>
                                <Text style={{ fontSize: 12.5, lineHeight: 17, color: c().muted }}>
                                  {opt().description}
                                </Text>
                              </If>
                            </View>
                          </Button>
                        )
                      }}
                    </Each>

                    <If when={canChooseOther()}>
                      <Button
                        testID={props.testID ? `${props.testID}-other-${q().id}` : `question-other-${q().id}`}
                        accessibilityLabel={tr(props.zh, '其他', 'Other')}
                        selected={otherSelected()}
                        disabled={!allowed()}
                        onPress={() => toggleOther(q().id, q().allowMultiple)}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 11,
                          minHeight: 42,
                          paddingHorizontal: 12,
                          paddingVertical: 9,
                          borderRadius: 10,
                          backgroundColor: otherSelected() ? c().soft : 'transparent',
                          borderWidth: 1,
                          borderColor: otherSelected() ? c().softLine : 'transparent',
                        }}
                      >
                        <View
                          style={{
                            width: 18,
                            height: 18,
                            borderRadius: q().allowMultiple ? 5 : 9,
                            borderWidth: 1.5,
                            alignItems: 'center',
                            justifyContent: 'center',
                            borderColor: otherSelected() ? c().prominent : c().strong,
                            backgroundColor: otherSelected() ? c().prominent : 'transparent',
                          }}
                        >
                          <If when={otherSelected()}>
                            <Text style={{ fontSize: 11, fontWeight: '700', color: c().onProminent }}>
                              {q().allowMultiple ? '✓' : '•'}
                            </Text>
                          </If>
                        </View>
                        <Text style={{ fontSize: 14.5, fontWeight: otherSelected() ? '600' : '500', color: c().text }}>
                          {tr(props.zh, '其他…', 'Other…')}
                        </Text>
                      </Button>
                    </If>
                  </View>
                </If>

                <If when={showInput()}>
                  <Input
                    testID={props.testID ? `${props.testID}-input-${q().id}` : `question-input-${q().id}`}
                    value={currentAns()?.customText ?? ''}
                    placeholder={
                      q().isSecret
                        ? tr(props.zh, '输入凭据…', 'Enter credential…')
                        : tr(props.zh, '输入你的回答…', 'Type your answer…')
                    }
                    masked={Boolean(q().isSecret)}
                    multiline={!q().isSecret}
                    readonly={!allowed()}
                    onChange={(e) => setCustomText(q().id, e.value, q().allowMultiple)}
                    style={{
                      minHeight: 44,
                      maxHeight: 132,
                      paddingHorizontal: 12,
                      paddingVertical: 10,
                      borderRadius: 12,
                      backgroundColor: c().surface,
                      borderWidth: 1,
                      borderColor: c().border,
                      color: c().text,
                      fontSize: 14.5,
                    }}
                  />
                </If>
              </View>
            )
          }}
        </Each>
      </Scroll>

      {/* Footer Submit */}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'flex-end',
          gap: 10,
          paddingHorizontal: 14,
          paddingVertical: 11,
          borderTopWidth: 1,
          borderColor: c().border,
        }}
      >
        <If
          when={locked()}
          else={
            <Button
              testID={props.testID ? `${props.testID}-submit` : `question-submit-${props.pending.interactionId}`}
              accessibilityLabel={tr(props.zh, '提交回答', 'Submit answer')}
              disabled={!canSubmit()}
              busy={submitting()}
              onPress={() => void handleSubmit()}
              style={{
                minHeight: 40,
                paddingHorizontal: 18,
                borderRadius: 999,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: canSubmit() ? c().prominent : c().hover,
              }}
            >
              <Text
                style={{
                  fontSize: 14.5,
                  fontWeight: '600',
                  color: canSubmit() ? c().onProminent : c().muted,
                }}
              >
                {tr(props.zh, '提交回答 ↑', 'Submit answer ↑')}
              </Text>
            </Button>
          }
        >
          <View
            testID={props.testID ? `${props.testID}-locked` : undefined}
            style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}
          >
            <Text style={{ fontSize: 14, fontWeight: '700', color: c().success }}>✓</Text>
            <Text style={{ fontSize: 13.5, fontWeight: '500', color: c().secondary }}>
              {tr(props.zh, '已提交，等待电脑确认', 'Submitted · Awaiting confirmation')}
            </Text>
          </View>
        </If>
      </View>
    </View>
  )
}
