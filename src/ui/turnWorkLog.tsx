import { corners } from './corners'
import { memo, useCallback, useEffect, useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import { Animated, ScrollView, StyleSheet, View } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import {
  Brain,
  Check,
  ChevronRight,
  Copy,
  FileCode,
  FileText,
  Globe,
  Search,
  Sparkles,
  Terminal,
  Wrench,
  type LucideIcon,
} from 'lucide-react-native'
import type { Message } from '../core'
import { FocusablePressable as Pressable } from './gestures'
import { IconButton, RevealMotion, Txt, styles, useKit, usePress, useRotation } from './kit'
import { RunStatus, join, stamp } from './flow'
import { useElapsed } from './motionClock'
import { ShimmerLabel, ThinkingOrb } from './chatLoading'
import {
  cleanToolArgumentsForDisplay,
  extractConciseToolDetailForTool,
  friendlyToolLabel,
  isToolActive,
  reasoningTail,
  resolveToolDisplay,
} from './streamMotion'
import { ArtifactStrip } from './richMedia'
import { readImages } from './turnLayout'

type Viewer = Omit<ComponentProps<typeof ArtifactStrip>, 'artifacts'>
type ToolItem = NonNullable<Message['tools']>[number]

function toolGlyph(name: string): LucideIcon {
  const n = name.toLowerCase()
  if (/(?:html_render|html_preview|kivio_preview)/.test(n)) return Sparkles
  if (/(?:bash|shell|exec|terminal|command|run|powershell|pwsh|cmd|\/mnt\/|\/bin\/|\/usr\/)/.test(n)) return Terminal
  if (/(?:edit|write|patch|replace|apply|save|create)/.test(n)) return FileCode
  if (/(?:read|view|open|cat|file|doc)/.test(n)) return FileText
  if (/(?:search|grep|glob|find|list|ls|lookup)/.test(n)) return Search
  if (/(?:web|fetch|http|url|browser|crawl|link)/.test(n)) return Globe
  return Wrench
}

function isToolFailed(tool: ToolItem): boolean {
  if (tool.error) return true
  const s = (tool.status || '').toLowerCase()
  return s === 'error' || s === 'failed' || s === 'rejected' || s === 'denied'
}

const EMPTY_TOOLS: ToolItem[] = []

const MiniCopyButton = memo(function MiniCopyButton({ text, label }: { text: string; label: string }) {
  const { c, t, feedback, notice } = useKit()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  const onCopy = useCallback(() => {
    Clipboard.setStringAsync(text)
      .then(() => {
        setCopied(true)
        feedback('confirm')
        notice(t('已复制', 'Copied'))
      })
      .catch(() => notice(t('复制失败', 'Could not copy')))
  }, [text, feedback, notice, t])
  return (
    <IconButton
      icon={copied ? Check : Copy}
      size={13.5}
      compact
      color={copied ? c.success : c.muted}
      label={label}
      onPress={onCopy}
    />
  )
})

const WorkLogToolRow = memo(function WorkLogToolRow({
  tool,
  createdAt,
  viewer,
}: {
  viewer: Viewer
  tool: ToolItem
  createdAt: number
}) {
  const { c, t, feedback, reduceMotion } = useKit()
  const [open, setOpen] = useState(false)
  const chevronStyle = useRotation(open, reduceMotion, '0deg', '90deg')
  const failed = isToolFailed(tool)
  const active = isToolActive(tool)
  const resolved = useMemo(() => resolveToolDisplay(tool), [tool])
  const { Icon, verb, detail } = useMemo(() => {
    const info = friendlyToolLabel(resolved.effectiveName, t)
    const nextVerb = info.known ? t(info.zhVerb, info.enVerb) : info.noun
    const rawDetail = extractConciseToolDetailForTool(tool, resolved)
    const nextDetail =
      rawDetail && rawDetail.trim().toLowerCase() !== nextVerb.trim().toLowerCase()
        ? rawDetail
        : undefined
    return {
      Icon: toolGlyph(resolved.effectiveName),
      verb: nextVerb,
      detail: nextDetail,
    }
  }, [tool, resolved, t])
  const hasRawArgs = Boolean(
    tool.arguments?.trim() || (resolved.innerArgs && Object.keys(resolved.innerArgs).length > 0),
  )
  const images = useMemo(() => readImages(tool), [tool])
  const hasPayload = Boolean(images.length || hasRawArgs || tool.output || tool.error)
  // Lazily parse & format full arguments only when the user actually expands this tool row.
  const cleanedArgs = useMemo(
    () =>
      open && hasRawArgs
        ? resolved.innerArgs && Object.keys(resolved.innerArgs).length > 0
          ? cleanToolArgumentsForDisplay(JSON.stringify(resolved.innerArgs))
          : cleanToolArgumentsForDisplay(tool.arguments)
        : undefined,
    [open, hasRawArgs, resolved.innerArgs, tool.arguments],
  )

  const toggle = useCallback(() => {
    if (!hasPayload) return
    feedback('select')
    setOpen((v) => !v)
  }, [hasPayload, feedback])

  return (
    <View>
      <Pressable
        accessibilityRole={hasPayload ? 'button' : 'text'}
        accessibilityState={hasPayload ? { expanded: open } : undefined}
        disabled={!hasPayload}
        hitSlop={{ top: 7, bottom: 7, left: 4, right: 4 }}
        onPress={toggle}
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: 7,
          minHeight: 28,
          paddingVertical: 3,
          paddingHorizontal: 6,
          marginHorizontal: -6,
          borderRadius: corners.pill,
          borderCurve: 'continuous',
          backgroundColor: pressed ? c.hover : 'transparent',
        })}
      >
        <View style={[styles.centered, { width: 18, height: 18 }]}>
          {active ? (
            <ThinkingOrb size={13} color={c.accent} />
          ) : (
            <Icon size={13.5} strokeWidth={1.75} color={failed ? c.danger : c.muted} />
          )}
        </View>
        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <Txt
            kind="meta"
            numberOfLines={1}
            style={{
              fontSize: 13.5,
              lineHeight: 19,
              fontWeight: failed ? '500' : '400',
              color: failed ? c.danger : c.secondary,
              flexShrink: detail ? 0 : 1,
            }}
          >
            {images.length ? t(`查看了 ${images.length} 张图片`, `Viewed ${images.length} image${images.length === 1 ? '' : 's'}`) : verb}
          </Txt>
          {!!detail && (
            <Txt
              kind="meta"
              numberOfLines={1}
              style={{
                fontSize: 13,
                lineHeight: 18,
                color: c.muted,
                flex: 1,
                minWidth: 0,
              }}
            >
              {detail}
            </Txt>
          )}
        </View>
        {hasPayload && (
          <Animated.View style={chevronStyle}>
            <ChevronRight size={12.5} strokeWidth={2} color={c.muted} />
          </Animated.View>
        )}
      </Pressable>

      {open && hasPayload && (
        <RevealMotion animate reduce={reduceMotion} offset={-4} duration={135}>
          <View
            style={{
              marginLeft: 22,
              marginTop: 4,
              marginBottom: 8,
              backgroundColor: c.surface,
              borderRadius: corners.inset,
              borderCurve: 'continuous',
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: failed ? c.dangerSoft : c.border,
              paddingHorizontal: 11,
              paddingVertical: 9,
              gap: 7,
            }}
          >
          <View style={[styles.wrap, { justifyContent: 'space-between', gap: 6 }]}>
            <Txt kind="mono" selectable style={{ fontSize: 12, fontWeight: '600', color: c.text, flexShrink: 1 }}>
              {resolved.effectiveName}
            </Txt>
            <RunStatus value={tool.status} />
          </View>
          {!!images.length && <ArtifactStrip {...viewer} artifacts={images} />}
          {!!cleanedArgs && (
            <Txt kind="mono" selectable style={{ fontSize: 12, lineHeight: 17.5, color: c.secondary }}>
              {cleanedArgs}
            </Txt>
          )}
          {!!tool.output && (
            <>
              <View
                style={[
                  styles.row,
                  {
                    borderTopColor: c.border,
                    borderTopWidth: StyleSheet.hairlineWidth,
                    paddingTop: 5,
                    justifyContent: 'space-between',
                  },
                ]}
              >
                <Txt kind="meta" style={{ fontSize: 11.5 }}>
                  {join(t('输出摘要', 'Output'), stamp(createdAt, true))}
                </Txt>
                <MiniCopyButton text={tool.output} label={t('复制输出', 'Copy output')} />
              </View>
              <ScrollView nestedScrollEnabled style={{ maxHeight: 220 }}>
                <Txt selectable kind="mono" style={{ fontSize: 12, lineHeight: 17.5 }}>
                  {tool.output}
                </Txt>
              </ScrollView>
            </>
          )}
          {!!tool.error && (
            <Txt selectable kind="mono" style={{ fontSize: 12, lineHeight: 17.5, color: c.danger }}>
              {tool.error}
            </Txt>
          )}
          </View>
        </RevealMotion>
      )}
    </View>
  )
})

const ExpandedReasoningRow = memo(function ExpandedReasoningRow({
  trimmedReasoning,
}: {
  trimmedReasoning: string
}) {
  const { c, t, feedback, reduceMotion } = useKit()
  const [reasoningOpen, setReasoningOpen] = useState(false)
  const reasoningChevron = useRotation(reasoningOpen, reduceMotion, '0deg', '90deg')
  const preview = useMemo(
    () => trimmedReasoning.replace(/\s+/g, ' ').slice(0, 90),
    [trimmedReasoning],
  )
  const toggleReasoning = useCallback(() => {
    feedback('select')
    setReasoningOpen((v) => !v)
  }, [feedback])

  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: reasoningOpen }}
        hitSlop={{ top: 7, bottom: 7, left: 4, right: 4 }}
        onPress={toggleReasoning}
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: 7,
          minHeight: 28,
          paddingVertical: 3,
          paddingHorizontal: 6,
          marginHorizontal: -6,
          borderRadius: corners.pill,
          borderCurve: 'continuous',
          backgroundColor: pressed ? c.hover : 'transparent',
        })}
      >
        <View style={[styles.centered, { width: 18, height: 18 }]}>
          <Brain size={13.5} strokeWidth={1.75} color={c.muted} />
        </View>
        <Txt
          kind="meta"
          numberOfLines={1}
          style={{ fontSize: 13.5, lineHeight: 19, color: c.secondary, flexShrink: 0 }}
        >
          {t('思考过程', 'Thinking')}
        </Txt>
        <Txt
          kind="meta"
          numberOfLines={1}
          style={{ fontSize: 13, lineHeight: 18, color: c.muted, flex: 1, minWidth: 0 }}
        >
          {preview}
        </Txt>
        <Animated.View style={reasoningChevron}>
          <ChevronRight size={12.5} strokeWidth={2} color={c.muted} />
        </Animated.View>
      </Pressable>
      {reasoningOpen && (
        <RevealMotion animate reduce={reduceMotion} offset={-4} duration={135}>
          <View
            style={{
              marginLeft: 22,
              marginTop: 4,
              marginBottom: 6,
              paddingLeft: 10,
              borderLeftWidth: 1.5,
              borderColor: c.border,
            }}
          >
            <ScrollView nestedScrollEnabled style={{ maxHeight: 240 }}>
              <Txt kind="meta" selectable style={{ fontSize: 13, lineHeight: 19.5, color: c.secondary }}>
                {trimmedReasoning}
              </Txt>
            </ScrollView>
          </View>
        </RevealMotion>
      )}
    </View>
  )
})

/**
 * T3 Code mobile style unified work-log disclosure:
 * - Whisper-quiet borderless fold row ("已思考 · 2 个步骤 ›") flowing seamlessly into prose
 * - Live shimmering status row while thinking or executing tools
 * - Expands inline into clean borderless WorkLogRows (reasoning + contextual tool rows)
 */
export const TurnWorkLog = memo(function TurnWorkLog({
  reasoning,
  tools,
  streaming,
  hasReplyBody,
  createdAt,
  color,
  leading,
  divider = false,
  expanded,
  onToggle,
  duration,
}: {
  expanded: boolean
  onToggle: () => void
  duration?: string
  reasoning?: string
  tools?: ToolItem[]
  streaming: boolean
  hasReplyBody: boolean
  createdAt: number
  color?: string
  leading?: ReactNode
  divider?: boolean
}) {
  const { c, t, feedback, reduceMotion } = useKit()
  const chevronStyle = useRotation(expanded, reduceMotion, '0deg', '90deg')

  const trimmedReasoning = reasoning?.trim() || ''
  const hasReasoning = trimmedReasoning.length > 0
  const toolList = tools ?? EMPTY_TOOLS
  const totalTools = toolList.length
  const { activeTools, failures } = useMemo(() => {
    if (!toolList.length) return { activeTools: EMPTY_TOOLS, failures: 0 }
    const active: ToolItem[] = []
    let failedCount = 0
    for (let i = 0; i < toolList.length; i++) {
      const item = toolList[i]!
      if (isToolActive(item)) active.push(item)
      if (isToolFailed(item)) failedCount++
    }
    return { activeTools: active, failures: failedCount }
  }, [toolList])

  const isLiveInitialThinking = streaming && hasReasoning && !hasReplyBody && totalTools === 0
  const isLiveBetweenTools = streaming && !hasReplyBody && totalTools > 0 && activeTools.length === 0
  const isLiveTool = streaming && activeTools.length > 0
  const isLive = isLiveInitialThinking || isLiveBetweenTools || isLiveTool

  const elapsed = useElapsed(createdAt, isLive)
  const ink = color || c.accent

  const pressFold = usePress(
    useCallback(() => {
      feedback('select')
      onToggle()
    }, [feedback, onToggle]),
  )

  if (!hasReasoning && totalTools === 0) return null

  const latestActive = activeTools.at(-1)
  const latestResolved = latestActive ? resolveToolDisplay(latestActive) : undefined
  const latestInfo = latestResolved ? friendlyToolLabel(latestResolved.effectiveName, t) : undefined
  const liveToolVerb = latestInfo
    ? activeTools.length > 1
      ? t(`${latestInfo.zhVerb} · +${activeTools.length - 1}`, `${latestInfo.enVerb} · +${activeTools.length - 1}`)
      : t(latestInfo.zhVerb, latestInfo.enVerb)
    : undefined
  const liveToolDetail = latestActive ? extractConciseToolDetailForTool(latestActive, latestResolved) : undefined
  const finishedCount = Math.max(0, totalTools - activeTools.length)
  const liveStepCounter = totalTools > 1 ? `${Math.min(totalTools, finishedCount + 1)}/${totalTools}` : undefined
  const liveTail = isLiveInitialThinking ? reasoningTail(trimmedReasoning, 1) : ''

  // Build concise single-line settled fold label.
  const settledLabel = duration
    ? t(`已处理 ${duration}`, `Worked for ${duration}`)
    : hasReasoning && totalTools > 0
      ? t(`已思考 · ${totalTools} 步`, `Thought · ${totalTools} ${totalTools === 1 ? 'step' : 'steps'}`)
      : hasReasoning
        ? t('思考过程', 'Thought')
        : t(`已执行 ${totalTools} 步`, `Ran ${totalTools} ${totalTools === 1 ? 'step' : 'steps'}`)

  return (
    <View
      style={{
        marginBottom: divider ? 2 : hasReplyBody ? 4 : 0,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        hitSlop={{ top: 7, bottom: 7, left: 4, right: 4 }}
        {...pressFold}
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: leading ? 7 : 6,
          minHeight: 30,
          paddingVertical: 3,
          paddingHorizontal: 6,
          marginHorizontal: -6,
          borderRadius: corners.pill,
          borderCurve: 'continuous',
          backgroundColor: pressed ? c.hover : 'transparent',
        })}
      >
        {leading && (
          <View style={[styles.centered, { flexShrink: 0 }]}>
            {leading}
          </View>
        )}
        {isLiveInitialThinking ? (
          <>
            <View style={[styles.centered, { width: 18, height: 18 }]}>
              <ThinkingOrb size={14} color={ink} />
            </View>
            <ShimmerLabel
              text={t('正在思考', 'Thinking')}
              fontSize={13.5}
              lineHeight={19}
              color={c.secondary}
              highlightColor={c.text}
            />
            {!!elapsed && (
              <Txt kind="meta" numberOfLines={1} style={{ fontSize: 12, color: c.muted, fontVariant: ['tabular-nums'], flexShrink: 0 }}>
                {elapsed}
              </Txt>
            )}
          </>
        ) : isLiveBetweenTools ? (
          <>
            <View style={[styles.centered, { width: 18, height: 18 }]}>
              <ThinkingOrb size={14} color={ink} />
            </View>
            <ShimmerLabel
              text={hasReasoning ? t('正在思考', 'Thinking') : t('正在整理回复', 'Composing reply')}
              fontSize={13.5}
              lineHeight={19}
              color={c.secondary}
              highlightColor={c.text}
            />
            <Txt kind="meta" numberOfLines={1} style={{ fontSize: 11.5, color: c.muted, fontVariant: ['tabular-nums'], flexShrink: 0 }}>
              {t(`${totalTools} 步`, `${totalTools} ${totalTools === 1 ? 'step' : 'steps'}`)}
            </Txt>
            {!!elapsed && (
              <Txt kind="meta" numberOfLines={1} style={{ fontSize: 12, color: c.muted, fontVariant: ['tabular-nums'], flexShrink: 0 }}>
                {elapsed}
              </Txt>
            )}
          </>
        ) : isLiveTool && liveToolVerb ? (
          <>
            <View style={[styles.centered, { width: 18, height: 18 }]}>
              <ThinkingOrb size={14} color={ink} />
            </View>
            <ShimmerLabel
              text={liveToolVerb}
              fontSize={13.5}
              lineHeight={19}
              color={c.secondary}
              highlightColor={c.text}
            />
            {!!liveToolDetail && (
              <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ fontSize: 12.5, color: c.muted, flexShrink: 1, minWidth: 0 }}>
                {liveToolDetail}
              </Txt>
            )}
            {!!liveStepCounter && (
              <Txt kind="meta" numberOfLines={1} style={{ fontSize: 11.5, color: c.muted, fontVariant: ['tabular-nums'], flexShrink: 0 }}>
                {liveStepCounter}
              </Txt>
            )}
          </>
        ) : (
          <>
            <Txt
              kind="meta"
              numberOfLines={1}
              ellipsizeMode="tail"
              style={{
                fontSize: 13.5,
                lineHeight: 19,
                fontWeight: '500',
                color: c.muted,
                flexShrink: 1,
                minWidth: 0,
                fontVariant: ['tabular-nums'],
              }}
            >
              {settledLabel}
            </Txt>
            {failures > 0 && (
              <Txt
                kind="meta"
                numberOfLines={1}
                style={{
                  fontSize: 12.5,
                  lineHeight: 18,
                  fontWeight: '500',
                  color: c.danger,
                  opacity: 0.85,
                  flexShrink: 0,
                }}
              >
                {t(`· ${failures} 失败`, `· ${failures} failed`)}
              </Txt>
            )}
          </>
        )}
        <Animated.View style={chevronStyle}>
          <ChevronRight size={13.5} strokeWidth={2} color={c.muted} />
        </Animated.View>
      </Pressable>

      {/* Single-line muted thought preview during initial pre-tool thinking */}
      {isLiveInitialThinking && !!liveTail && !expanded && (
        <Txt
          kind="meta"
          numberOfLines={1}
          ellipsizeMode="tail"
          style={{
            fontSize: 12.5,
            lineHeight: 17,
            color: c.muted,
            paddingLeft: leading ? 27 : 24,
            paddingTop: 1,
            paddingBottom: 2,
          }}
        >
          {liveTail}
        </Txt>
      )}

      {divider && (
        <View
          pointerEvents="none"
          style={{
            height: 1,
            backgroundColor: c.border,
            marginTop: expanded ? 4 : 5,
          }}
        />
      )}
    </View>
  )
})

// The single header controls disclosure, but details stay between the same
// text and delivery segments in both the live and restored message.
export const TurnWorkDetails = memo(function TurnWorkDetails({ tools, reasoning, createdAt, viewer }: {
  viewer: Viewer
  tools: ToolItem[]; reasoning?: string; createdAt: number
}) {
  const { c, reduceMotion } = useKit()
  const trimmedReasoning = reasoning?.trim() || ''
  const hasReasoning = !!trimmedReasoning
  const toolList = tools
  const totalTools = tools.length
  return (
    <RevealMotion animate reduce={reduceMotion} offset={-4} duration={135}>
      <View style={{ paddingTop: 4, paddingBottom: 4, gap: 2 }}>
      {hasReasoning && (
        totalTools === 0 ? (
          <View
            style={{
              marginLeft: 6,
              paddingLeft: 12,
              borderLeftWidth: 1.5,
              borderColor: c.border,
              paddingVertical: 2,
            }}
          >
            <ScrollView nestedScrollEnabled style={{ maxHeight: 260 }}>
              <Txt kind="meta" selectable style={{ fontSize: 13, lineHeight: 19.5, color: c.secondary }}>
                {trimmedReasoning}
              </Txt>
            </ScrollView>
          </View>
        ) : (
          <ExpandedReasoningRow trimmedReasoning={trimmedReasoning} />
        )
      )}

      {toolList.map((tool) => (
        <WorkLogToolRow key={tool.id} tool={tool} createdAt={createdAt} viewer={viewer} />
      ))}
      </View>
    </RevealMotion>
  )
})
