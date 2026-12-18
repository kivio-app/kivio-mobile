// High-craft NSH AI Chat message cards:
// - UserMessageCard (tokenized mentions/commands/skills, attachments, delivery issue strip)
// - AssistantMessageCard (NSH native streaming TextView, ReasoningFold, TurnWorkLog, SubagentNoticeCard,
//   DelegationCard, DeliverableDiffCard, html_render WebView card, and Copy/Quote/Select/Fork action bar)
import {
  Clipboard,
  Image,
  Scroll,
  Text,
  View,
  WebView,
  computed,
  linkedSignal,
  openUrl,
  signal,
} from 'nsh'
import { Button, Collapsible, Sheet, TextView, type TextViewCodeActionEvent, type TextViewLinkPressEvent } from 'nsh/base'
import type {
  Artifact,
  Delivery,
  Message,
  MessageAttachment,
  MessageTool,
  Subagent,
} from '../../src/core/types'
import {
  extractQuotablePassages,
  formatQuotedMarkdown,
  segmentUserMessageTokens,
  type InlineMessageSegment,
  type QuotablePassage,
} from './composerTokens'
import {
  formatDurationMs,
  formatSubagentStatus,
  isSystemOrSubagentNotice,
  normalizeSubagentStatus,
  parseSubagentNotice,
  stripUserRuntimeEnvelope,
  type ParsedSubagentNotice,
  type ParsedTaskResult,
  type SubagentTaskStatus,
} from './subagentParser'
import {
  buildThemedHtml,
  currentPalette,
  friendlyToolInfo,
  isDarkScheme,
  isImageName,
  parseFileLinkTarget,
  safeHaptic,
  tr,
} from './utils'

// ---------------------------------------------------------------------------
// Delivery issue strip for UserMessageCard
// ---------------------------------------------------------------------------

export interface UserMessageCardProps {
  message: Message
  delivery?: Delivery
  zh?: boolean
  testID?: string
  onOpenFile?: (path: string, lineStart?: number, lineEnd?: number) => void
  onOpenConversation?: (conversationId: string) => void
  onOpenAttachment?: (attachment: MessageAttachment) => void
  onReconcileDelivery?: (delivery: Delivery) => void
  onRestoreDelivery?: (delivery: Delivery) => void
  onDismissDelivery?: (delivery: Delivery) => void
  onCopy?: (text: string) => void
  onQuote?: (quotedMarkdown: string) => void
  onFork?: (messageId: string) => void
  onLongPress?: (message: Message) => void
}

function deliveryStatusInfo(state: Delivery['state'], zh?: boolean) {
  const c = currentPalette()
  switch (state) {
    case 'queued':
      return { label: tr(zh, '排队等待发送', 'Queued to send'), color: c.muted, bg: c.surface }
    case 'sending':
      return { label: tr(zh, '正在发送…', 'Sending…'), color: c.sky, bg: c.skySoft }
    case 'paused':
      return { label: tr(zh, '发送已暂停', 'Delivery paused'), color: c.warning, bg: c.warningSoft }
    case 'unknown':
      return { label: tr(zh, '状态未确认，请核对', 'Delivery unconfirmed'), color: c.warning, bg: c.warningSoft }
    case 'rejected':
      return { label: tr(zh, '发送被拒绝', 'Delivery rejected'), color: c.danger, bg: c.dangerSoft }
    default:
      return { label: tr(zh, '已送达', 'Delivered'), color: c.success, bg: c.successSoft }
  }
}

export function UserMessageCard(props: UserMessageCardProps) {
  const c = () => currentPalette()
  const cleanedText = computed(() => stripUserRuntimeEnvelope(props.message.content || ''))
  const segments = computed<InlineMessageSegment[]>(() => segmentUserMessageTokens(cleanedText()))
  const attachments = computed(() => props.message.attachments ?? [])
  const hasDeliveryIssue = computed(() => {
    const d = props.delivery
    return Boolean(d && d.state !== 'accepted' && d.state !== 'sending')
  })

  const renderChip = (seg: InlineMessageSegment, idx: number) => {
    if (seg.kind === 'text') {
      return (
        <Text
          style={{
            fontSize: 15.5,
            lineHeight: 22,
            color: c().text,
          }}
        >
          {seg.text}
        </Text>
      )
    }

    if (seg.kind === 'command' || seg.kind === 'skill') {
      const isSkill = seg.kind === 'skill'
      return (
        <View
          testID={props.testID ? `${props.testID}-token-${idx}` : undefined}
          style={{
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: 7,
            backgroundColor: isSkill ? c().indigoSoft : c().soft,
            borderWidth: 1,
            borderColor: isSkill ? c().indigo : c().softLine,
          }}
        >
          <Text
            style={{
              fontSize: 13.5,
              lineHeight: 18,
              fontWeight: '600',
              color: isSkill ? c().indigo : c().accent,
            }}
          >
            {seg.text}
          </Text>
        </View>
      )
    }

    // Mention chip (`@file`, `@[Title](chat:id)`, `@bot`, `@plugin`)
    const filePath = seg.filePath
    const conversationId = seg.conversationId
    const clickable = Boolean((filePath && props.onOpenFile) || (conversationId && props.onOpenConversation))
    const handlePress = () => {
      safeHaptic('selection')
      if (conversationId && props.onOpenConversation) {
        props.onOpenConversation(conversationId)
      } else if (filePath && props.onOpenFile) {
        props.onOpenFile(filePath)
      }
    }

    return (
      <Button
        testID={
          props.testID
            ? `${props.testID}-mention-${idx}`
            : conversationId
              ? `mention-chat-${conversationId}`
              : filePath
                ? `mention-file-${filePath}`
                : undefined
        }
        accessibilityLabel={
          conversationId
            ? tr(props.zh, `打开对话 ${seg.display}`, `Open conversation ${seg.display}`)
            : filePath
              ? tr(props.zh, `打开文件 ${filePath}`, `Open file ${filePath}`)
              : seg.display
        }
        disabled={!clickable}
        onPress={handlePress}
        style={{
          paddingHorizontal: 8,
          paddingVertical: 2,
          borderRadius: 8,
          backgroundColor: conversationId ? c().indigoSoft : c().soft,
          borderWidth: 1,
          borderColor: conversationId ? c().indigo : c().softLine,
        }}
      >
        <Text
          style={{
            fontSize: 13.5,
            lineHeight: 18,
            fontWeight: '600',
            color: conversationId ? c().indigo : c().accent,
          }}
        >
          {conversationId ? `↗ ${seg.display}` : seg.display}
        </Text>
      </Button>
    )
  }

  return (
    <View
      testID={props.testID ?? `user-msg-${props.message.id}`}
      style={{
        width: '100%',
        alignItems: 'flex-end',
        paddingHorizontal: 14,
        paddingVertical: 6,
        gap: 6,
      }}
    >
      <View
        onLongPress={() => props.onLongPress?.(props.message)}
        style={{
          maxWidth: '86%',
          borderRadius: 20,
          borderBottomRightRadius: 6,
          paddingHorizontal: 14,
          paddingVertical: 10,
          backgroundColor: c().bubble,
          borderWidth: 1,
          borderColor: c().border,
          gap: 8,
        }}
      >
        <If when={attachments().length > 0}>
          <Scroll horizontal scrollbar={false} contentStyle={{ flexDirection: 'row', gap: 8 }}>
            <Each of={attachments()} key={(att, i) => `${att.name}-${att.path ?? i}`}>
              {(att, idx) => {
                const isMemory = Boolean(att().path?.startsWith('memory://'))
                const isImg = isImageName(att().name, att().mimeType)
                const imgSrc =
                  att().content && att().content!.startsWith('data:image/') ? att().content : undefined
                return (
                  <Button
                    testID={props.testID ? `${props.testID}-att-${idx()}` : undefined}
                    accessibilityLabel={att().name}
                    onPress={() => {
                      safeHaptic('selection')
                      props.onOpenAttachment?.(att())
                    }}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 6,
                      paddingHorizontal: 9,
                      paddingVertical: 5,
                      borderRadius: 11,
                      backgroundColor: c().card,
                      borderWidth: 1,
                      borderColor: isMemory ? c().indigo : c().border,
                    }}
                  >
                    <If when={Boolean(imgSrc)}>
                      <Image
                        src={imgSrc!}
                        style={{ width: 28, height: 28, borderRadius: 6, objectFit: 'cover' }}
                      />
                    </If>
                    <Text
                      style={{
                        fontSize: 12.5,
                        fontWeight: '500',
                        color: isMemory ? c().indigo : c().text,
                      }}
                    >
                      {isMemory ? `✦ ${att().name}` : isImg ? `🖼 ${att().name}` : `📎 ${att().name}`}
                    </Text>
                  </Button>
                )
              }}
            </Each>
          </Scroll>
        </If>

        <If when={cleanedText().length > 0}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4 }}>
            <Each of={segments()} key={(seg, i) => `${seg.kind}-${i}-${seg.text.slice(0, 12)}`}>
              {(seg, idx) => renderChip(seg(), idx())}
            </Each>
          </View>
        </If>
      </View>

      <If when={hasDeliveryIssue() ? props.delivery : undefined}>
        {(delivery) => {
          const info = () => deliveryStatusInfo(delivery().state, props.zh)
          return (
            <View
              testID={props.testID ? `${props.testID}-delivery` : `delivery-${delivery().id}`}
              style={{
                maxWidth: '86%',
                flexDirection: 'row',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 8,
                paddingHorizontal: 11,
                paddingVertical: 7,
                borderRadius: 12,
                backgroundColor: info().bg,
                borderWidth: 1,
                borderColor: c().border,
              }}
            >
              <Text style={{ fontSize: 12.5, fontWeight: '600', color: info().color }}>
                {info().label}
              </Text>
              <If when={Boolean(delivery().error)}>
                <Text style={{ fontSize: 12, color: c().secondary }}>{delivery().error}</Text>
              </If>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                <If when={delivery().state === 'unknown' && Boolean(props.onReconcileDelivery)}>
                  <Button
                    accessibilityLabel={tr(props.zh, '核对发送状态', 'Reconcile delivery')}
                    onPress={() => {
                      safeHaptic('selection')
                      props.onReconcileDelivery?.(delivery())
                    }}
                    style={{
                      paddingHorizontal: 9,
                      paddingVertical: 4,
                      borderRadius: 999,
                      backgroundColor: c().card,
                      borderWidth: 1,
                      borderColor: c().border,
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '600', color: c().accent }}>
                      {tr(props.zh, '核对状态', 'Reconcile')}
                    </Text>
                  </Button>
                </If>
                <If when={Boolean(props.onRestoreDelivery)}>
                  <Button
                    accessibilityLabel={tr(props.zh, '恢复到草稿', 'Restore to draft')}
                    onPress={() => {
                      safeHaptic('selection')
                      props.onRestoreDelivery?.(delivery())
                    }}
                    style={{
                      paddingHorizontal: 9,
                      paddingVertical: 4,
                      borderRadius: 999,
                      backgroundColor: c().card,
                      borderWidth: 1,
                      borderColor: c().border,
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '600', color: c().text }}>
                      {tr(props.zh, '恢复草稿', 'Restore to draft')}
                    </Text>
                  </Button>
                </If>
                <If when={Boolean(props.onDismissDelivery)}>
                  <Button
                    accessibilityLabel={tr(props.zh, '忽略', 'Dismiss')}
                    onPress={() => props.onDismissDelivery?.(delivery())}
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                      borderRadius: 999,
                    }}
                  >
                    <Text style={{ fontSize: 12, color: c().muted }}>{tr(props.zh, '忽略', 'Dismiss')}</Text>
                  </Button>
                </If>
              </View>
            </View>
          )
        }}
      </If>
    </View>
  )
}

// ---------------------------------------------------------------------------
// ReasoningFold (`nsh/base` Collapsible with reveal)
// ---------------------------------------------------------------------------

export interface ReasoningFoldProps {
  reasoning: string
  streaming?: boolean
  stepCount?: number
  defaultOpen?: boolean
  zh?: boolean
  testID?: string
}

export function ReasoningFold(props: ReasoningFoldProps) {
  const c = () => currentPalette()
  const open = signal(Boolean(props.defaultOpen))

  const rollingPreview = computed(() => {
    const lines = props.reasoning
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    return lines.slice(-3).join(' · ')
  })

  const headerLabel = computed(() => {
    if (props.streaming) {
      return tr(props.zh, '正在思考…', 'Thinking…')
    }
    if (props.stepCount && props.stepCount > 0) {
      return tr(props.zh, `已思考 · ${props.stepCount} 步`, `Thought · ${props.stepCount} steps`)
    }
    return tr(props.zh, '思考过程', 'Reasoning')
  })

  return (
    <View
      testID={props.testID}
      style={{
        borderRadius: 14,
        backgroundColor: c().surface,
        borderWidth: 1,
        borderColor: props.streaming ? c().softLine : c().border,
        overflow: 'hidden',
      }}
    >
      <Collapsible
        open={open()}
        reveal
        content={
          <View
            selectable
            style={{
              paddingHorizontal: 12,
              paddingBottom: 11,
              paddingTop: 6,
              borderTopWidth: 1,
              borderColor: c().border,
            }}
          >
            <Text
              style={{
                fontSize: 13,
                lineHeight: 19,
                color: c().secondary,
              }}
            >
              {props.reasoning}
            </Text>
          </View>
        }
      >
        <Button
          accessibilityLabel={headerLabel()}
          expanded={open()}
          onPress={() => {
            safeHaptic('selection')
            open.update((v) => !v)
          }}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingHorizontal: 12,
            paddingVertical: 9,
          }}
        >
          <View
            style={{
              width: 8,
              height: 8,
              borderRadius: 4,
              backgroundColor: props.streaming ? c().accent : c().muted,
            }}
          />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ fontSize: 13, fontWeight: '600', color: props.streaming ? c().accent : c().secondary }}>
              {headerLabel()}
            </Text>
            <If when={Boolean(props.streaming && !open() && rollingPreview())}>
              <Text
                style={{
                  fontSize: 12,
                  lineHeight: 16,
                  color: c().muted,
                  numberOfLines: 2,
                }}
              >
                {rollingPreview()}
              </Text>
            </If>
          </View>
          <Text style={{ fontSize: 12, color: c().muted }}>{open() ? '▾' : '▸'}</Text>
        </Button>
      </Collapsible>
    </View>
  )
}

// ---------------------------------------------------------------------------
// HtmlRenderCard (sandboxed WebView for `tool.htmlRender`)
// ---------------------------------------------------------------------------

export interface HtmlRenderCardProps {
  title: string
  html: string
  initialHeight?: number
  zh?: boolean
  onSendPrompt?: (prompt: string) => void
  onOpenUrl?: (url: string) => void
}

export function HtmlRenderCard(props: HtmlRenderCardProps) {
  const c = () => currentPalette()
  const height = signal(Math.max(120, Math.min(props.initialHeight ?? 260, 560)))
  const themedHtml = computed(() => buildThemedHtml(props.html, c(), isDarkScheme(), true))

  return (
    <View
      style={{
        borderRadius: 14,
        borderWidth: 1,
        borderColor: c().border,
        backgroundColor: c().card,
        overflow: 'hidden',
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: 12,
          paddingVertical: 7,
          backgroundColor: c().surface,
          borderBottomWidth: 1,
          borderColor: c().border,
        }}
      >
        <Text style={{ fontSize: 12.5, fontWeight: '600', color: c().secondary }}>
          ◫ {props.title || tr(props.zh, '交互视图', 'Interactive view')}
        </Text>
      </View>
      <WebView
        html={themedHtml()}
        incognito
        allowNavigation={[]}
        style={{ width: '100%', height: height() }}
        onMessage={(e) => {
          try {
            const msg = JSON.parse(e.data) as { type?: string; height?: number; text?: string; url?: string }
            if (msg.type === 'kivio_height' && typeof msg.height === 'number' && msg.height > 40) {
              height.set(Math.min(Math.max(msg.height, 100), 600))
            } else if (msg.type === 'kivio_send_prompt' && typeof msg.text === 'string' && msg.text.trim()) {
              props.onSendPrompt?.(msg.text.trim())
            } else if (msg.type === 'kivio_open_url' && typeof msg.url === 'string') {
              if (props.onOpenUrl) props.onOpenUrl(msg.url)
              else void openUrl(msg.url)
            }
          } catch {
            // ignore non-JSON postMessage
          }
        }}
      />
    </View>
  )
}

// ---------------------------------------------------------------------------
// TurnWorkLog (collapsible tool calls timeline)
// ---------------------------------------------------------------------------

export interface TurnWorkLogProps {
  tools: MessageTool[]
  defaultOpen?: boolean
  zh?: boolean
  testID?: string
  resolveHtml?: (attachmentId: string) => string | undefined
  onOpenArtifact?: (artifact: Artifact) => void
  onSendPrompt?: (prompt: string) => void
  onOpenUrl?: (url: string) => void
}

function toolStatusDotColor(status: string): string {
  const c = currentPalette()
  const s = status.trim().toLowerCase()
  if (s === 'running' || s === 'pending' || s === 'in_progress') return c.sky
  if (s === 'failed' || s === 'error' || s === 'rejected') return c.danger
  if (s === 'completed' || s === 'success' || s === 'done') return c.success
  return c.muted
}

function ToolRow(props: {
  tool: MessageTool
  zh?: boolean
  resolveHtml?: (attachmentId: string) => string | undefined
  onOpenArtifact?: (artifact: Artifact) => void
  onSendPrompt?: (prompt: string) => void
  onOpenUrl?: (url: string) => void
}) {
  const c = () => currentPalette()
  const open = signal(false)
  const copied = signal(false)
  const info = computed(() => friendlyToolInfo(props.tool, props.zh))
  const hasDetails = computed(() =>
    Boolean(props.tool.arguments || props.tool.output || props.tool.error || props.tool.artifacts?.length),
  )
  const htmlContent = computed(() =>
    props.tool.htmlRender ? props.resolveHtml?.(props.tool.htmlRender.attachmentId) : undefined,
  )

  return (
    <View
      style={{
        borderRadius: 11,
        backgroundColor: c().card,
        borderWidth: 1,
        borderColor: props.tool.error ? c().danger : c().border,
        overflow: 'hidden',
      }}
    >
      <Collapsible
        open={open()}
        reveal
        content={
          <View
            style={{
              paddingHorizontal: 10,
              paddingBottom: 10,
              paddingTop: 6,
              borderTopWidth: 1,
              borderColor: c().border,
              gap: 8,
            }}
          >
            <If when={Boolean(props.tool.arguments)}>
              <View style={{ gap: 3 }}>
                <Text style={{ fontSize: 11.5, fontWeight: '600', color: c().muted }}>
                  {tr(props.zh, '参数', 'Arguments')}
                </Text>
                <View
                  selectable
                  style={{
                    padding: 8,
                    borderRadius: 8,
                    backgroundColor: c().surface,
                  }}
                >
                  <Text style={{ fontSize: 12, lineHeight: 17, color: c().secondary }}>
                    {props.tool.arguments}
                  </Text>
                </View>
              </View>
            </If>

            <If when={Boolean(props.tool.output)}>
              <View style={{ gap: 3 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <Text style={{ fontSize: 11.5, fontWeight: '600', color: c().muted }}>
                    {tr(props.zh, '输出', 'Output')}
                  </Text>
                  <Button
                    accessibilityLabel={tr(props.zh, '复制输出', 'Copy output')}
                    onPress={() => {
                      void Clipboard.writeText(props.tool.output ?? '').then(() => {
                        copied.set(true)
                        safeHaptic('selection')
                        setTimeout(() => copied.set(false), 1400)
                      })
                    }}
                    style={{ paddingHorizontal: 6, paddingVertical: 2 }}
                  >
                    <Text style={{ fontSize: 11.5, color: c().accent }}>
                      {copied() ? tr(props.zh, '已复制', 'Copied') : tr(props.zh, '复制', 'Copy')}
                    </Text>
                  </Button>
                </View>
                <Scroll style={{ maxHeight: 180 }} contentStyle={{ padding: 8 }} class="rounded-lg bg-muted">
                  <View selectable>
                    <Text style={{ fontSize: 12, lineHeight: 17, color: c().text }}>
                      {props.tool.output}
                    </Text>
                  </View>
                </Scroll>
              </View>
            </If>

            <If when={Boolean(props.tool.error)}>
              <View
                selectable
                style={{
                  padding: 8,
                  borderRadius: 8,
                  backgroundColor: c().dangerSoft,
                }}
              >
                <Text style={{ fontSize: 12, lineHeight: 17, color: c().danger }}>
                  {props.tool.error}
                </Text>
              </View>
            </If>

            <If when={Boolean(props.tool.artifacts?.length)}>
              <Scroll horizontal scrollbar={false} contentStyle={{ flexDirection: 'row', gap: 6 }}>
                <Each of={props.tool.artifacts ?? []} key={(a, i) => a.id ?? `${a.name}-${i}`}>
                  {(art) => (
                    <Button
                      onPress={() => props.onOpenArtifact?.(art())}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        paddingHorizontal: 8,
                        paddingVertical: 5,
                        borderRadius: 8,
                        backgroundColor: c().surface,
                        borderWidth: 1,
                        borderColor: c().border,
                      }}
                    >
                      <If when={Boolean(art().dataUrl && isImageName(art().name, art().mimeType))}>
                        <Image
                          src={art().dataUrl!}
                          style={{ width: 22, height: 22, borderRadius: 4, objectFit: 'cover' }}
                        />
                      </If>
                      <Text style={{ fontSize: 12, color: c().text }}>{art().name}</Text>
                    </Button>
                  )}
                </Each>
              </Scroll>
            </If>
          </View>
        }
      >
        <Button
          disabled={!hasDetails()}
          expanded={hasDetails() ? open() : undefined}
          onPress={() => {
            if (!hasDetails()) return
            safeHaptic('selection')
            open.update((v) => !v)
          }}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingHorizontal: 10,
            paddingVertical: 8,
          }}
        >
          <View
            style={{
              width: 7,
              height: 7,
              borderRadius: 4,
              backgroundColor: toolStatusDotColor(props.tool.status),
            }}
          />
          <Text style={{ fontSize: 12.5, color: c().muted }}>{info().icon}</Text>
          <Text style={{ fontSize: 13, fontWeight: '600', color: c().text }}>{info().verb}</Text>
          <If when={Boolean(info().detail)}>
            <Text
              style={{
                flex: 1,
                fontSize: 12.5,
                color: c().muted,
                numberOfLines: 1,
              }}
            >
              {info().detail}
            </Text>
          </If>
          <If when={hasDetails()}>
            <Text style={{ fontSize: 11.5, color: c().muted }}>{open() ? '▾' : '▸'}</Text>
          </If>
        </Button>
      </Collapsible>

      <If when={Boolean(props.tool.htmlRender && htmlContent())}>
        <View style={{ padding: 8, paddingTop: 0 }}>
          <HtmlRenderCard
            title={props.tool.htmlRender!.title}
            html={htmlContent()!}
            initialHeight={props.tool.htmlRender!.height}
            zh={props.zh}
            onSendPrompt={props.onSendPrompt}
            onOpenUrl={props.onOpenUrl}
          />
        </View>
      </If>
    </View>
  )
}

export function TurnWorkLog(props: TurnWorkLogProps) {
  const c = () => currentPalette()
  const open = signal(Boolean(props.defaultOpen))

  const runningCount = computed(() =>
    props.tools.filter((t) => {
      const s = t.status.toLowerCase()
      return s === 'running' || s === 'pending' || s === 'in_progress'
    }).length,
  )
  const failedCount = computed(() =>
    props.tools.filter((t) => {
      const s = t.status.toLowerCase()
      return s === 'failed' || s === 'error' || Boolean(t.error)
    }).length,
  )

  const summary = computed(() => {
    const n = props.tools.length
    if (runningCount() > 0) {
      return tr(props.zh, `正在执行工具 · ${runningCount()}/${n}`, `Running tools · ${runningCount()}/${n}`)
    }
    if (failedCount() > 0) {
      return tr(props.zh, `已调用 ${n} 项工具 · ${failedCount()} 项失败`, `Used ${n} tools · ${failedCount()} failed`)
    }
    return tr(props.zh, `已调用 ${n} 项工具`, `Used ${n} ${n === 1 ? 'tool' : 'tools'}`)
  })

  return (
    <View
      testID={props.testID}
      style={{
        borderRadius: 14,
        backgroundColor: c().surface,
        borderWidth: 1,
        borderColor: runningCount() > 0 ? c().softLine : c().border,
        overflow: 'hidden',
      }}
    >
      <Collapsible
        open={open()}
        reveal
        content={
          <View style={{ padding: 8, paddingTop: 4, gap: 6 }}>
            <Each of={props.tools} key={(tool) => tool.id}>
              {(tool) => (
                <ToolRow
                  tool={tool()}
                  zh={props.zh}
                  resolveHtml={props.resolveHtml}
                  onOpenArtifact={props.onOpenArtifact}
                  onSendPrompt={props.onSendPrompt}
                  onOpenUrl={props.onOpenUrl}
                />
              )}
            </Each>
          </View>
        }
      >
        <Button
          accessibilityLabel={summary()}
          expanded={open()}
          onPress={() => {
            safeHaptic('selection')
            open.update((v) => !v)
          }}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingHorizontal: 12,
            paddingVertical: 9,
          }}
        >
          <View
            style={{
              width: 8,
              height: 8,
              borderRadius: 4,
              backgroundColor:
                runningCount() > 0 ? c().sky : failedCount() > 0 ? c().danger : c().success,
            }}
          />
          <Text style={{ flex: 1, fontSize: 13, fontWeight: '600', color: c().secondary }}>{summary()}</Text>
          <Text style={{ fontSize: 12, color: c().muted }}>{open() ? '▾' : '▸'}</Text>
        </Button>
      </Collapsible>
    </View>
  )
}

// ---------------------------------------------------------------------------
// SubagentNoticeCard & DelegationCard
// ---------------------------------------------------------------------------

function statusPalette(status: SubagentTaskStatus) {
  const c = currentPalette()
  switch (status) {
    case 'completed':
      return { fg: c.success, bg: c.successSoft }
    case 'failed':
      return { fg: c.danger, bg: c.dangerSoft }
    case 'running':
      return { fg: c.sky, bg: c.skySoft }
    case 'aborted':
    case 'cancelled':
      return { fg: c.warning, bg: c.warningSoft }
    default:
      return { fg: c.muted, bg: c.surface }
  }
}

function TaskResultItemCard(props: {
  result: ParsedTaskResult
  zh?: boolean
  onOpenThread?: (threadId: string) => void
}) {
  const c = () => currentPalette()
  const open = signal(false)
  const copied = signal(false)
  const tone = () => statusPalette(props.result.status)
  const title = () => props.result.label || props.result.id
  const hasBody = () => Boolean(props.result.output || props.result.error || props.result.abortReason || props.result.mergeSummary)

  return (
    <View
      style={{
        borderRadius: 14,
        backgroundColor: c().card,
        borderWidth: 1,
        borderColor: c().border,
        overflow: 'hidden',
      }}
    >
      <Collapsible
        open={open()}
        reveal
        content={
          <View
            style={{
              padding: 12,
              borderTopWidth: 1,
              borderColor: c().border,
              gap: 8,
            }}
          >
            <If when={Boolean(props.result.error)}>
              <View selectable style={{ padding: 8, borderRadius: 8, backgroundColor: c().dangerSoft }}>
                <Text style={{ fontSize: 13, color: c().danger }}>
                  {props.result.error}
                </Text>
              </View>
            </If>
            <If when={Boolean(props.result.abortReason)}>
              <View selectable style={{ padding: 8, borderRadius: 8, backgroundColor: c().warningSoft }}>
                <Text style={{ fontSize: 13, color: c().warning }}>
                  {props.result.abortReason}
                </Text>
              </View>
            </If>
            <If when={Boolean(props.result.mergeSummary)}>
              <View selectable style={{ padding: 8, borderRadius: 8, backgroundColor: c().surface }}>
                <Text style={{ fontSize: 12.5, color: c().secondary }}>
                  {props.result.mergeSummary}
                </Text>
              </View>
            </If>
            <If when={Boolean(props.result.output)}>
              <TextView
                markdown={props.result.output!}
                options={{ math: true, alerts: true, links: true }}
                selectable
                codeBlockActions={[{ id: 'copy' }]}
              />
            </If>
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
              <If when={Boolean(props.result.output || props.result.error)}>
                <Button
                  onPress={() => {
                    const txt = [props.result.output, props.result.error].filter(Boolean).join('\n\n')
                    void Clipboard.writeText(txt).then(() => {
                      copied.set(true)
                      setTimeout(() => copied.set(false), 1400)
                    })
                  }}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: 999,
                    backgroundColor: c().surface,
                    borderWidth: 1,
                    borderColor: c().border,
                  }}
                >
                  <Text style={{ fontSize: 12, color: c().secondary }}>
                    {copied() ? tr(props.zh, '已复制', 'Copied') : tr(props.zh, '复制结果', 'Copy result')}
                  </Text>
                </Button>
              </If>
            </View>
          </View>
        }
      >
        <Button
          disabled={!hasBody()}
          expanded={hasBody() ? open() : undefined}
          onPress={() => {
            if (!hasBody()) return
            safeHaptic('selection')
            open.update((v) => !v)
          }}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingHorizontal: 12,
            paddingVertical: 10,
          }}
        >
          <View
            style={{
              paddingHorizontal: 8,
              paddingVertical: 2,
              borderRadius: 999,
              backgroundColor: tone().bg,
            }}
          >
            <Text style={{ fontSize: 11.5, fontWeight: '600', color: tone().fg }}>
              {formatSubagentStatus(props.result.status, props.zh !== false)}
            </Text>
          </View>
          <Text style={{ flex: 1, fontSize: 14, fontWeight: '600', color: c().text, numberOfLines: 1 }}>
            {title()}
          </Text>
          <If when={Boolean(props.result.duration)}>
            <Text style={{ fontSize: 12, color: c().muted }}>{props.result.duration}</Text>
          </If>
          <If when={hasBody()}>
            <Text style={{ fontSize: 12, color: c().muted }}>{open() ? '▾' : '▸'}</Text>
          </If>
        </Button>
      </Collapsible>
    </View>
  )
}

export interface SubagentNoticeCardProps {
  notice: ParsedSubagentNotice
  zh?: boolean
  testID?: string
  onOpenThread?: (threadId: string) => void
}

export function SubagentNoticeCard(props: SubagentNoticeCardProps) {
  const c = () => currentPalette()

  return (
    <If when={!(props.notice.kind === 'system_notice' && props.notice.variant === 'hidden_context')}>
      <View testID={props.testID} style={{ gap: 8 }}>
        <If when={props.notice.kind === 'task_results'}>
          <Each
            of={props.notice.kind === 'task_results' ? props.notice.results : []}
            key={(r, i) => `${r.id}-${r.jobId ?? i}`}
          >
            {(res) => (
              <TaskResultItemCard result={res()} zh={props.zh} onOpenThread={props.onOpenThread} />
            )}
          </Each>
        </If>

        <If when={props.notice.kind === 'irc_message'}>
          <View
            selectable
            style={{
              padding: 12,
              borderRadius: 14,
              backgroundColor: c().surface,
              borderWidth: 1,
              borderColor: c().border,
              gap: 4,
            }}
          >
            <Text style={{ fontSize: 12.5, fontWeight: '600', color: c().indigo }}>
              {props.notice.kind === 'irc_message'
                ? tr(props.zh, `来自 ${props.notice.from}`, `From ${props.notice.from}`)
                : ''}
            </Text>
            <Text style={{ fontSize: 14, lineHeight: 20, color: c().text }}>
              {props.notice.kind === 'irc_message' ? props.notice.body : ''}
            </Text>
          </View>
        </If>

        <If when={props.notice.kind === 'delegation_wake' || props.notice.kind === 'system_notice'}>
          <View
            selectable
            style={{
              padding: 11,
              borderRadius: 12,
              backgroundColor: c().surface,
              borderWidth: 1,
              borderColor: c().border,
              gap: 4,
            }}
          >
            <Text style={{ fontSize: 12, fontWeight: '600', color: c().muted }}>
              {props.notice.kind === 'delegation_wake'
                ? tr(props.zh, '委派任务通知', 'Delegated task notice')
                : tr(props.zh, '系统提示', 'System notice')}
            </Text>
            <Text style={{ fontSize: 13.5, lineHeight: 19, color: c().secondary }}>
              {props.notice.kind === 'delegation_wake' || props.notice.kind === 'system_notice'
                ? props.notice.body
                : ''}
            </Text>
          </View>
        </If>
      </View>
    </If>
  )
}

export interface DelegationCardProps {
  subagent: Subagent
  zh?: boolean
  testID?: string
  onOpenThread?: (threadId: string) => void
  onCancel?: (taskId: string) => void
}

export function DelegationCard(props: DelegationCardProps) {
  const c = () => currentPalette()
  const normStatus = () => normalizeSubagentStatus(props.subagent.status)
  const tone = () =>
    props.subagent.waitingForInput
      ? { fg: c().warning, bg: c().warningSoft }
      : statusPalette(normStatus())
  const statusLabel = () =>
    props.subagent.waitingForInput
      ? tr(props.zh, '等待输入', 'Waiting for input')
      : formatSubagentStatus(normStatus(), props.zh !== false)
  const durationLabel = () => {
    const start = props.subagent.startedAt ?? props.subagent.createdAt
    const end = props.subagent.finishedAt
    if (start && end && end >= start) return formatDurationMs(end - start)
    return undefined
  }
  const canCancel = () =>
    Boolean(props.subagent.cancellable && props.subagent.currentTaskId && props.onCancel)

  return (
    <View
      testID={props.testID ?? `delegation-${props.subagent.id}`}
      style={{
        padding: 12,
        borderRadius: 14,
        backgroundColor: c().card,
        borderWidth: 1,
        borderColor: normStatus() === 'running' ? c().softLine : c().border,
        gap: 8,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View
          style={{
            paddingHorizontal: 8,
            paddingVertical: 2,
            borderRadius: 999,
            backgroundColor: tone().bg,
          }}
        >
          <Text style={{ fontSize: 11.5, fontWeight: '600', color: tone().fg }}>{statusLabel()}</Text>
        </View>
        <Text style={{ flex: 1, fontSize: 14, fontWeight: '600', color: c().text, numberOfLines: 1 }}>
          {props.subagent.name}
        </Text>
        <If when={Boolean(durationLabel())}>
          <Text style={{ fontSize: 12, color: c().muted }}>{durationLabel()}</Text>
        </If>
      </View>

      <If when={Boolean(props.subagent.activity || props.subagent.model || props.subagent.runtime)}>
        <Text style={{ fontSize: 13, lineHeight: 18, color: c().secondary }}>
          {props.subagent.activity || [props.subagent.runtime, props.subagent.model].filter(Boolean).join(' · ')}
        </Text>
      </If>

      <If when={Boolean(props.subagent.error)}>
        <Text style={{ fontSize: 12.5, lineHeight: 18, color: c().danger }}>{props.subagent.error}</Text>
      </If>

      <If when={Boolean(props.subagent.threadId && props.onOpenThread) || canCancel()}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 2 }}>
          <If when={Boolean(props.subagent.threadId && props.onOpenThread)}>
            <Button
              accessibilityLabel={tr(props.zh, '打开子对话', 'Open child thread')}
              onPress={() => {
                safeHaptic('selection')
                props.onOpenThread?.(props.subagent.threadId!)
              }}
              style={{
                paddingHorizontal: 11,
                paddingVertical: 5,
                borderRadius: 999,
                backgroundColor: c().soft,
                borderWidth: 1,
                borderColor: c().softLine,
              }}
            >
              <Text style={{ fontSize: 12.5, fontWeight: '600', color: c().accent }}>
                {tr(props.zh, '打开子对话 ↗', 'Open child thread ↗')}
              </Text>
            </Button>
          </If>
          <If when={canCancel()}>
            <Button
              accessibilityLabel={tr(props.zh, '取消子任务', 'Cancel task')}
              onPress={() => {
                safeHaptic('warning')
                props.onCancel?.(props.subagent.currentTaskId!)
              }}
              style={{
                paddingHorizontal: 11,
                paddingVertical: 5,
                borderRadius: 999,
                backgroundColor: c().dangerSoft,
              }}
            >
              <Text style={{ fontSize: 12.5, fontWeight: '600', color: c().danger }}>
                {tr(props.zh, '取消', 'Cancel')}
              </Text>
            </Button>
          </If>
        </View>
      </If>
    </View>
  )
}

// ---------------------------------------------------------------------------
// DeliverableDiffCard
// ---------------------------------------------------------------------------

export interface DeliverableDiffCardProps {
  diffId: string
  title?: string
  additions?: number
  deletions?: number
  fileCount?: number
  zh?: boolean
  testID?: string
  onOpenDiff: (diffId: string) => void
}

export function DeliverableDiffCard(props: DeliverableDiffCardProps) {
  const c = () => currentPalette()
  return (
    <Button
      testID={props.testID ?? `diff-card-${props.diffId}`}
      accessibilityLabel={props.title || tr(props.zh, '查看本轮代码改动', 'Inspect turn diff')}
      onPress={() => {
        safeHaptic('selection')
        props.onOpenDiff(props.diffId)
      }}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 13,
        paddingVertical: 11,
        borderRadius: 14,
        backgroundColor: c().card,
        borderWidth: 1,
        borderColor: c().border,
      }}
    >
      <View
        style={{
          width: 30,
          height: 30,
          borderRadius: 9,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: c().soft,
        }}
      >
        <Text style={{ fontSize: 14, fontWeight: '700', color: c().accent }}>±</Text>
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: 14, fontWeight: '600', color: c().text }}>
          {props.title || tr(props.zh, '查看本轮代码改动', 'Inspect turn changes')}
        </Text>
        <If when={props.fileCount !== undefined || props.additions !== undefined || props.deletions !== undefined}>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <If when={props.fileCount !== undefined}>
              <Text style={{ fontSize: 12, color: c().muted }}>
                {tr(props.zh, `${props.fileCount} 个文件`, `${props.fileCount} files`)}
              </Text>
            </If>
            <If when={props.additions !== undefined}>
              <Text style={{ fontSize: 12, fontWeight: '600', color: c().success }}>+{props.additions}</Text>
            </If>
            <If when={props.deletions !== undefined}>
              <Text style={{ fontSize: 12, fontWeight: '600', color: c().danger }}>-{props.deletions}</Text>
            </If>
          </View>
        </If>
      </View>
      <Text style={{ fontSize: 14, color: c().muted }}>›</Text>
    </Button>
  )
}

// ---------------------------------------------------------------------------
// AssistantMessageCard (NSH native streaming TextView + full agent anatomy)
// ---------------------------------------------------------------------------

export interface AssistantMessageCardProps {
  message: Message
  subagents?: Subagent[]
  zh?: boolean
  testID?: string
  showActionBar?: boolean
  resolveHtml?: (attachmentId: string) => string | undefined
  onOpenFile?: (path: string, lineStart?: number, lineEnd?: number) => void
  onOpenUrl?: (url: string) => void
  onOpenDiff?: (diffId: string) => void
  onOpenThread?: (threadId: string) => void
  onCancelSubagent?: (taskId: string) => void
  onOpenArtifact?: (artifact: Artifact) => void
  onSendPrompt?: (prompt: string) => void
  onCopy?: (text: string) => void
  onQuote?: (quotedMarkdown: string) => void
  onSelectPassages?: (message: Message, passages: QuotablePassage[]) => void
  onFork?: (messageId: string) => void
  onCodeCopied?: (code: string, language?: string) => void
}

export function AssistantMessageCard(props: AssistantMessageCardProps) {
  const c = () => currentPalette()
  const copied = linkedSignal(() => {
    const _id = props.message.id
    return false
  })
  const passageSheetOpen = signal(false)

  const parsedNotice = computed(() => {
    if (!isSystemOrSubagentNotice(props.message)) return undefined
    return parseSubagentNotice(props.message.content, {
      id: props.message.id,
      role: props.message.role,
      delegationTaskId: props.message.delegationTaskId,
      ircMessage: props.message.ircMessage,
    })
  })

  const passages = computed(() => extractQuotablePassages(props.message.content || ''))
  const hasTools = computed(() => Boolean(props.message.tools?.length))
  const hasSubagents = computed(() => Boolean(props.subagents?.length))
  const hasArtifacts = computed(() => Boolean(props.message.artifacts?.length))
  const showActions = computed(
    () => props.showActionBar !== false && !props.message.streaming && Boolean(props.message.content?.trim()) && !parsedNotice(),
  )

  const handleLinkPress = (e: TextViewLinkPressEvent) => {
    const url = e.url
    const fileTarget = parseFileLinkTarget(url)
    if (fileTarget && props.onOpenFile) {
      safeHaptic('selection')
      props.onOpenFile(fileTarget.path, fileTarget.lineStart, fileTarget.lineEnd)
      return
    }
    if (props.onOpenUrl) {
      props.onOpenUrl(url)
      return
    }
    if (/^https?:\/\//i.test(url)) {
      void openUrl(url)
    }
  }

  const handleCodeBlockAction = (e: TextViewCodeActionEvent) => {
    if (e.id === 'copy') {
      void Clipboard.writeText(e.code.code).catch(() => {})
      safeHaptic('success')
      props.onCodeCopied?.(e.code.code, e.code.language)
    }
  }

  const handleCopyFull = () => {
    const text = props.message.content || ''
    if (!text) return
    void Clipboard.writeText(text)
      .then(() => {
        copied.set(true)
        safeHaptic('success')
        props.onCopy?.(text)
        setTimeout(() => copied.set(false), 1600)
      })
      .catch(() => {
        props.onCopy?.(text)
      })
  }

  return (
    <View
      testID={props.testID ?? `assistant-msg-${props.message.id}`}
      style={{
        width: '100%',
        paddingHorizontal: 16,
        paddingVertical: 8,
        gap: 10,
      }}
    >
      <If when={Boolean(parsedNotice())}>
        <SubagentNoticeCard
          notice={parsedNotice()!}
          zh={props.zh}
          onOpenThread={props.onOpenThread}
        />
      </If>

      <If when={!parsedNotice()}>
        <If when={Boolean(props.message.reasoning?.trim())}>
          <ReasoningFold
            reasoning={props.message.reasoning!}
            streaming={Boolean(props.message.streaming && !props.message.content?.trim())}
            stepCount={props.message.tools?.length}
            zh={props.zh}
            testID={props.testID ? `${props.testID}-reasoning` : undefined}
          />
        </If>

        <If when={hasTools()}>
          <TurnWorkLog
            tools={props.message.tools!}
            zh={props.zh}
            testID={props.testID ? `${props.testID}-worklog` : undefined}
            resolveHtml={props.resolveHtml}
            onOpenArtifact={props.onOpenArtifact}
            onSendPrompt={props.onSendPrompt}
            onOpenUrl={props.onOpenUrl}
          />
        </If>

        <If when={Boolean(props.message.content?.trim())}>
          <TextView
            testID={props.testID ? `${props.testID}-markdown` : undefined}
            markdown={props.message.content}
            options={{
              streaming: Boolean(props.message.streaming),
              math: true,
              alerts: true,
              links: true,
            }}
            selectable
            codeBlockActions={[{ id: 'copy' }]}
            onCodeBlockAction={handleCodeBlockAction}
            onLinkPress={handleLinkPress}
            streamingCaret={
              props.message.streaming ? (
                <View
                  style={{
                    width: 7,
                    height: 15,
                    borderRadius: 2,
                    backgroundColor: c().accent,
                  }}
                />
              ) : undefined
            }
          />
        </If>

        <If when={hasSubagents()}>
          <View style={{ gap: 8 }}>
            <Each of={props.subagents ?? []} key={(sub) => sub.id}>
              {(sub) => (
                <DelegationCard
                  subagent={sub()}
                  zh={props.zh}
                  onOpenThread={props.onOpenThread}
                  onCancel={props.onCancelSubagent}
                />
              )}
            </Each>
          </View>
        </If>

        <If when={hasArtifacts()}>
          <Scroll horizontal scrollbar={false} contentStyle={{ flexDirection: 'row', gap: 8 }}>
            <Each of={props.message.artifacts ?? []} key={(a, i) => a.id ?? `${a.name}-${i}`}>
              {(art) => (
                <Button
                  onPress={() => props.onOpenArtifact?.(art())}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: 10,
                    backgroundColor: c().surface,
                    borderWidth: 1,
                    borderColor: c().border,
                  }}
                >
                  <If when={Boolean(art().dataUrl && isImageName(art().name, art().mimeType))}>
                    <Image
                      src={art().dataUrl!}
                      style={{ width: 24, height: 24, borderRadius: 5, objectFit: 'cover' }}
                    />
                  </If>
                  <Text style={{ fontSize: 12.5, color: c().text }}>{art().name}</Text>
                </Button>
              )}
            </Each>
          </Scroll>
        </If>

        <If when={Boolean(props.message.diffId && props.onOpenDiff)}>
          <DeliverableDiffCard
            diffId={props.message.diffId!}
            zh={props.zh}
            onOpenDiff={(id) => props.onOpenDiff?.(id)}
          />
        </If>

        <If when={Boolean(props.message.error)}>
          <View
            selectable
            style={{
              padding: 11,
              borderRadius: 12,
              backgroundColor: c().dangerSoft,
              borderWidth: 1,
              borderColor: c().danger,
            }}
          >
            <Text style={{ fontSize: 13.5, lineHeight: 19, color: c().danger }}>
              {props.message.error}
            </Text>
          </View>
        </If>

        <If when={showActions()}>
          <View
            testID={props.testID ? `${props.testID}-actions` : undefined}
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 6,
              paddingTop: 2,
            }}
          >
            <Button
              testID={props.testID ? `${props.testID}-copy` : undefined}
              accessibilityLabel={tr(props.zh, '复制回复', 'Copy reply')}
              onPress={handleCopyFull}
              style={{
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 999,
                backgroundColor: c().surface,
                borderWidth: 1,
                borderColor: c().border,
              }}
            >
              <Text style={{ fontSize: 12, color: copied() ? c().success : c().muted }}>
                {copied() ? tr(props.zh, '✓ 已复制', '✓ Copied') : tr(props.zh, '复制', 'Copy')}
              </Text>
            </Button>

            <If when={Boolean(props.onQuote)}>
              <Button
                testID={props.testID ? `${props.testID}-quote` : undefined}
                accessibilityLabel={tr(props.zh, '引用回复', 'Quote reply')}
                onPress={() => {
                  safeHaptic('selection')
                  props.onQuote?.(formatQuotedMarkdown(props.message.content))
                }}
                style={{
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  borderRadius: 999,
                  backgroundColor: c().surface,
                  borderWidth: 1,
                  borderColor: c().border,
                }}
              >
                <Text style={{ fontSize: 12, color: c().muted }}>{tr(props.zh, '引用', 'Quote')}</Text>
              </Button>
            </If>

            <If when={passages().length > 0 && Boolean(props.onSelectPassages || props.onQuote)}>
              <Button
                testID={props.testID ? `${props.testID}-select` : undefined}
                accessibilityLabel={tr(props.zh, '选段引用', 'Select passage')}
                onPress={() => {
                  safeHaptic('selection')
                  if (props.onSelectPassages) {
                    props.onSelectPassages(props.message, passages())
                  } else {
                    passageSheetOpen.set(true)
                  }
                }}
                style={{
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  borderRadius: 999,
                  backgroundColor: c().surface,
                  borderWidth: 1,
                  borderColor: c().border,
                }}
              >
                <Text style={{ fontSize: 12, color: c().muted }}>{tr(props.zh, '选段', 'Select')}</Text>
              </Button>
            </If>

            <If when={Boolean(props.onFork)}>
              <Button
                testID={props.testID ? `${props.testID}-fork` : undefined}
                accessibilityLabel={tr(props.zh, '从此处分支对话', 'Fork from here')}
                onPress={() => {
                  safeHaptic('selection')
                  props.onFork?.(props.message.id)
                }}
                style={{
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  borderRadius: 999,
                  backgroundColor: c().surface,
                  borderWidth: 1,
                  borderColor: c().border,
                }}
              >
                <Text style={{ fontSize: 12, color: c().muted }}>
                  {tr(props.zh, '从此处分支', 'Fork from here')}
                </Text>
              </Button>
            </If>
          </View>
        </If>
      </If>

      <Sheet
        open={passageSheetOpen()}
        onOpenChange={(e) => passageSheetOpen.set(e.open)}
        side="bottom"
        closeOnSwipe
        detents={['medium', 'large']}
        grabber
        accessibilityLabel={tr(props.zh, '选择段落引用', 'Select passage to quote')}
        popupStyle={{
          backgroundColor: c().elevated,
          borderTopLeftRadius: 24,
          borderTopRightRadius: 24,
          padding: 16,
          gap: 10,
        }}
        backdropStyle={{ backgroundColor: c().scrim }}
      >
        <Text style={{ fontSize: 16, fontWeight: '600', color: c().text }}>
          {tr(props.zh, '选择要引用的段落', 'Select a passage to quote')}
        </Text>
        <Scroll style={{ flex: 1 }} contentStyle={{ gap: 8, paddingBottom: 16 }}>
          <Each of={passages()} key={(p) => p.id}>
            {(passage) => (
              <Button
                onPress={() => {
                  props.onQuote?.(formatQuotedMarkdown(passage().text))
                  passageSheetOpen.set(false)
                }}
                style={{
                  padding: 12,
                  borderRadius: 12,
                  backgroundColor: c().surface,
                  borderWidth: 1,
                  borderColor: c().border,
                  gap: 4,
                }}
              >
                <If when={passage().kind === 'code'}>
                  <Text style={{ fontSize: 11.5, fontWeight: '600', color: c().accent }}>
                    {passage().label ? `Code · ${passage().label}` : 'Code'}
                  </Text>
                </If>
                <Text style={{ fontSize: 13.5, lineHeight: 19, color: c().text, numberOfLines: 4 }}>
                  {passage().text}
                </Text>
              </Button>
            )}
          </Each>
        </Scroll>
      </Sheet>
    </View>
  )
}
