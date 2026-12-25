import { corners } from './corners'
import { ReservePaneSwipe } from './paneGesture'
import { citationCell, citationDigits, copyCitedTable, referenceText, type ReplyReferences } from './phoneCitedReply'
import { replyParagraphs } from './replyParagraphs'
import { citationLabel, useOpenReplyLink } from './phoneSources'
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Image, ScrollView, StyleSheet, Text, View, useWindowDimensions, type TextProps } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { metricWidths, proseWidths, tableLayout, tableMetrics } from './tableMetrics'
import { chartFocus } from './phoneVisual'
import { VisualCard } from './phoneCards'
import { AlertCircle, AlertTriangle, ChevronRight, ChartNoAxesColumn, ChartNoAxesCombined, Check, CheckSquare, Code, Copy, Eye, FileText, Folder, Image as ImageIcon, Info, Lightbulb, OctagonAlert, Sigma, Sparkles, Square, Table2, WrapText } from 'lucide-react-native'
import { IconButton, Txt, styles, useKit, useLayoutMetrics } from './kit'
import { FocusablePressable as Pressable } from './gestures'
import {
  artifactLink,
  bareWebUrl,
  createReader,
  fileLink,
  imageLink,
  isErrorDetailsFence,
  parseBoldInlineSegments,
  parseQuoteAlert,
  streamingTableRows,
  tableAlignments,
  tableRows,
  unescapeMarkdownText,
  webLink,
  type ArtifactLink,
  type Block,
  type FileLink,
  type ImageLink,
  type QuoteAlertKind,
  type TableAlignment,
} from './markdown'
import { formatLatexMath, looksLikeInlineDollarMath } from './mathFormat'
import { formatCodeLanguage, highlightCode, syntaxTokenStyles } from './codeHighlight'
import { AttachmentImageTile, CodePreviewSheet, ImageLightBox, isImageName } from './richMedia'
import { StreamingCursor, ThinkingOrb } from './chatLoading'
import { sanitizeStreamingInlineMarkdown, trimStreamingCodeBody } from './streamMotion'
import type { Artifact } from '../core'

export const ReplyFileHandlerContext = createContext<((link: FileLink) => void) | undefined>(undefined)
export const ReplyImageContext = createContext<{ hostId: string; conversationId: string; online: boolean } | undefined>(undefined)
export const ReplyArtifactsContext = createContext<ReadonlyMap<string, Artifact> | undefined>(undefined)
// Opt in only for chat prose. Code blocks, error details and file controls
// retain their own selection and copy behavior.
export type ReplyTextActions = Pick<TextProps, 'onLongPress' | 'accessibilityActions' | 'onAccessibilityAction' | 'accessibilityHint' | 'accessibilityRole'>
const ProseActions = createContext<ReplyTextActions | undefined>(undefined)
const References = createContext<ReplyReferences | undefined>(undefined)

const HEADING_STYLES = {
  1: { fontSize: 19, lineHeight: 26, fontWeight: '600' as const, letterSpacing: -0.25 },
  2: { fontSize: 17, lineHeight: 24, fontWeight: '600' as const, letterSpacing: -0.15 },
  3: { fontSize: 15.5, lineHeight: 22, fontWeight: '600' as const },
  4: { fontSize: 14.5, lineHeight: 21, fontWeight: '600' as const },
}

const WEIGHT_STYLES = {
  '500': { fontWeight: '500' as const },
  '600': { fontWeight: '600' as const },
}

const INLINE_CODE_BG_LIGHT = 'rgba(28, 28, 30, 0.065)'
const INLINE_CODE_BG_DARK = 'rgba(255, 255, 255, 0.09)'
const CODE_HEADER_BG_LIGHT = 'rgba(28, 28, 30, 0.035)'
const CODE_HEADER_BG_DARK = 'rgba(255, 255, 255, 0.04)'
const TABLE_STRIPE_LIGHT = 'rgba(28, 28, 30, 0.024)'
const TABLE_STRIPE_DARK = 'rgba(255, 255, 255, 0.028)'
const TABLE_CELL_DIVIDER_LIGHT = 'rgba(28, 28, 30, 0.06)'
const TABLE_CELL_DIVIDER_DARK = 'rgba(255, 255, 255, 0.07)'
const EMPTY_METRICS = new Map<number, never>()
const MAX_LIVE_HIGHLIGHT_CHARS = 4500

const replyStyles = StyleSheet.create({
  root: { gap: 11 },
  blockStack: { gap: 6 },
  bodyText: { fontSize: 15.5, lineHeight: 24 },
  tableBodyText: { fontSize: 13.5, lineHeight: 20, fontVariant: ['tabular-nums'] },
  headingTopLg: { marginTop: 10 },
  headingTopSm: { marginTop: 7 },
  inlineIconWrap: {
    width: 14,
    height: 14,
    justifyContent: 'center',
    alignItems: 'center',
    transform: [{ translateY: 2 }],
  },
  bold: { fontWeight: '600' },
  strike: { textDecorationLine: 'line-through' },
  italic: { fontStyle: 'italic' },
  inlineCode: { fontSize: 13.5, lineHeight: 20 },
  tableInlineCode: { fontSize: 12.5, lineHeight: 18 },
  link: { textDecorationLine: 'underline' },
  footnote: { fontSize: 16, fontWeight: '600', fontVariant: ['tabular-nums'] },
  fileLabel: { fontWeight: '500' },
  listRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  checkboxWrap: { paddingTop: 4 },
  bulletMarker: { minWidth: 10, fontSize: 15.5, lineHeight: 24, fontVariant: ['tabular-nums'] },
  orderedMarker: { minWidth: 18, fontSize: 15.5, lineHeight: 24, fontVariant: ['tabular-nums'] },
  listBody: { flex: 1 },
  listBodyChecked: { flex: 1, opacity: 0.72 },
  tableCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: corners.field,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  tableHeader: {
    paddingLeft: 12,
    paddingRight: 4,
    minHeight: 34,
    gap: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tableTitle: { flex: 1, fontSize: 12, fontWeight: '500', fontVariant: ['tabular-nums'] },
  tableRow: { flexDirection: 'row' },
  tableCell: { paddingHorizontal: 11, paddingVertical: 8 },
  hr: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
  quote: { borderLeftWidth: 3, paddingLeft: 12, paddingVertical: 2 },
  alertCard: {
    borderRadius: corners.field,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    borderLeftWidth: 3,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
  },
  alertHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  alertTitle: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  mathCard: {
    borderRadius: corners.field,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  mathBodyPad: { paddingHorizontal: 16, paddingVertical: 14, flexGrow: 1, justifyContent: 'center' },
  mathDisplayText: { fontSize: 16, lineHeight: 25, textAlign: 'center', letterSpacing: 0.15 },
  inlineMath: { fontStyle: 'italic' },
  codeCard: {
    borderRadius: corners.field,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  codeHeader: {
    paddingLeft: 12,
    paddingRight: 4,
    minHeight: 34,
    gap: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  codeActions: { flexDirection: 'row', alignItems: 'center' },
  codeLang: { flex: 1, fontSize: 12, fontWeight: '500' },
  codeBodyPad: { paddingHorizontal: 14, paddingVertical: 12 },
  codeText: { writingDirection: 'ltr', textAlign: 'left' },
  cursorRow: { flexDirection: 'row', alignItems: 'center' },
})

const INLINE_MD_RE =
  /(\x60\x60(?:[^\x60\n]|\x60(?!\x60))+\x60\x60|\x60[^\x60\n]+\x60|!\[[^\]\n]{0,240}\]\((?:[^()\n]|\([^()\n]{1,80}\)){1,4096}\)|\[[^\]\n]{1,240}\]\((?:<?https?:\/\/(?:[^\s()<>]|\([^\s()<>]{1,120}\)){1,2048}>?|<?artifact:[a-z0-9_./:-]{1,200}>?|(?:<?(?:file:\/\/|sandbox:|\/[^\s/]|~[\\/]|[A-Za-z]:[\\/]))(?:[^()\n]|\([^()\n]{1,80}\)){0,2048})\)|\\\([^\n]{1,240}?\\\)|(?<!\\)\$(?!\s|\d[\d,.]*(?:\s|$))(?:\\.|[^$\n]){1,240}?(?<!\s)\$|\*\*\*[^*\n]+\*\*\*|\*\*(?:\x60[^\x60\n]+\x60|[^*\n])+\*\*|__(?:\x60[^\x60\n]+\x60|[^_\n])+__|~~[^~\n]+~~|\*(?!\s)[^*\n]+?(?<!\s)\*|(?<![A-Za-z0-9_])_(?!\s)[^_\n]+?(?<!\s)_(?![A-Za-z0-9_])|https:\/\/[^\s<>"\x60]{1,2048})/gi

function hasInlineMarkdownSyntax(text: string): boolean {
  return (
    text.includes('*') ||
    text.includes('\x60') ||
    text.includes('[') ||
    text.includes('~') ||
    text.includes('_') ||
    text.includes('$') ||
    text.includes('\\') ||
    text.includes('https://')
  )
}

type RichSpanProps = {
  text: string
  headingLevel?: number
  headingTop?: boolean
  quote?: boolean
  compact?: boolean
  align?: TableAlignment
  weight?: '500' | '600'
  showCursor?: boolean
}

const PlainSpan = memo(function PlainSpan({
  text,
  headingLevel,
  headingTop,
  quote,
  compact,
  align,
  weight,
  showCursor,
}: RichSpanProps) {
  const { c } = useKit()
  const actions = useContext(ProseActions)
  const headingStyle = headingLevel
    ? HEADING_STYLES[headingLevel === 1 ? 1 : headingLevel === 2 ? 2 : headingLevel === 3 ? 3 : 4]
    : undefined
  const headingMargin =
    headingLevel && headingTop
      ? headingLevel === 1
        ? replyStyles.headingTopLg
        : replyStyles.headingTopSm
      : undefined
  return (
    <Txt
      kind={headingLevel ? 'title' : 'body'}
      selectable={!actions}
      {...actions}
      accessibilityRole={headingLevel ? 'header' : actions?.accessibilityRole}
      style={[
        headingStyle ?? (compact ? replyStyles.tableBodyText : replyStyles.bodyText),
        headingMargin,
        weight && WEIGHT_STYLES[weight],
        align && align !== 'left' && { textAlign: align },
        quote && { color: c.secondary },
      ]}
    >
      {text}
      {showCursor && <StreamingCursor inline />}
    </Txt>
  )
})

const InlineImageLinkText = memo(function InlineImageLinkText({
  img,
  onOpenFile,
  onOpenLightBox,
}: {
  img: ImageLink
  onOpenFile: (fl: FileLink) => void
  onOpenLightBox: (box: { uri: string; title?: string }) => void
}) {
  const { c, t, feedback } = useKit()
  const actions = useContext(ProseActions)
  const artifactsById = useContext(ReplyArtifactsContext)
  const resolved = img.kind === 'artifact' && img.artifactId ? artifactsById?.get(img.artifactId) : undefined
  return (
    <Text
      accessibilityRole="button"
      onLongPress={actions?.onLongPress}
      onPress={() => {
        feedback('select')
        if (img.kind === 'web' || img.kind === 'data') {
          onOpenLightBox({ uri: img.src, title: img.alt })
        } else if (resolved?.dataUrl) {
          onOpenLightBox({ uri: resolved.dataUrl, title: img.alt || resolved.name })
        } else if (resolved?.path) {
          onOpenFile({
            label: resolved.name || img.alt || 'image',
            path: resolved.path,
            displayName: resolved.name || img.alt || 'image',
            isDir: false,
            rawTarget: resolved.path,
          })
        } else if (img.path) {
          onOpenFile({
            label: img.alt || 'image',
            path: img.path,
            displayName: img.alt || 'image',
            isDir: false,
            rawTarget: img.src,
          })
        }
      }}
      style={[replyStyles.fileLabel, { color: c.accent }]}
    >
      <View pointerEvents="none" collapsable={false} style={replyStyles.inlineIconWrap}>
        <ImageIcon size={13.5} strokeWidth={1.9} color={c.accent} />
      </View>
      {'\u2009' + (img.alt || resolved?.name || t('图片', 'Image'))}
    </Text>
  )
})

const FormattedSpan = memo(function FormattedSpan({
  text,
  headingLevel,
  headingTop,
  quote,
  compact,
  align,
  weight,
  showCursor,
}: RichSpanProps) {
  const { c, dark, t, feedback, notice } = useKit()
  const actions = useContext(ProseActions)
  const references = useContext(References)
  const onOpenFile = useContext(ReplyFileHandlerContext)
  const artifactsById = useContext(ReplyArtifactsContext)
  const [inlineLightBox, setInlineLightBox] = useState<{ uri: string; title?: string } | null>(null)
  const open = useOpenReplyLink()
  const prose = (value: string) =>
    referenceText(unescapeMarkdownText(value), references, (source, index) => (
    <Text
      key={index}
      accessibilityRole="link"
      accessibilityLabel={citationLabel(source, t)}
      onLongPress={actions?.onLongPress}
      onPress={() => open(source)}
      style={[replyStyles.footnote, { color: c.accent }]}
    >
      {'\u202f' + citationDigits(source.id) + '\u2009'}
    </Text>
  ))
  const openFile = useCallback(
    (fl: FileLink) => {
      feedback('select')
      if (onOpenFile) {
        onOpenFile(fl)
        return
      }
      Clipboard.setStringAsync(fl.path)
        .then(() => notice(t('已复制路径 · ', 'Copied path · ') + fl.displayName))
        .catch(() => notice(t('复制失败', 'Could not copy')))
    },
    [feedback, onOpenFile, notice, t],
  )
  const openArtifact = useCallback(
    (al: ArtifactLink) => {
      feedback('select')
      const resolved = artifactsById?.get(al.artifactId)
      if (resolved) {
        if (resolved.dataUrl && isImageName(resolved.name, resolved.mimeType) && !resolved.path) {
          setInlineLightBox({ uri: resolved.dataUrl, title: resolved.name || al.label })
          return
        }
        if (resolved.path && onOpenFile) {
          onOpenFile({
            label: resolved.name || al.label,
            path: resolved.path,
            displayName: resolved.name || al.label,
            isDir: false,
            rawTarget: resolved.path,
          })
          return
        }
      }
      if (
        onOpenFile &&
        !al.label.includes('..') &&
        (/[./\\]/.test(al.label) || /\.[a-z0-9]{1,10}$/i.test(al.label))
      ) {
        onOpenFile({
          label: al.label,
          path: al.label,
          displayName: al.label,
          isDir: /[\\/]$/.test(al.label),
          rawTarget: al.rawTarget,
        })
        return
      }
      Clipboard.setStringAsync(resolved?.name || al.label)
        .then(() => notice(t('已复制名称 · ', 'Copied · ') + (resolved?.name || al.label)))
        .catch(() => notice(t('复制失败', 'Could not copy')))
    },
    [artifactsById, feedback, onOpenFile, notice, t],
  )
  const parts = useMemo(() => text.split(INLINE_MD_RE), [text])
  const headingStyle = headingLevel
    ? HEADING_STYLES[headingLevel === 1 ? 1 : headingLevel === 2 ? 2 : headingLevel === 3 ? 3 : 4]
    : undefined
  const headingMargin =
    headingLevel && headingTop
      ? headingLevel === 1
        ? replyStyles.headingTopLg
        : replyStyles.headingTopSm
      : undefined
  const inlineCodeBg = dark ? INLINE_CODE_BG_DARK : INLINE_CODE_BG_LIGHT
  return (
    <>
      <Txt
        kind={headingLevel ? 'title' : 'body'}
        selectable={!actions}
        {...actions}
        accessibilityRole={headingLevel ? 'header' : actions?.accessibilityRole}
        style={[
          headingStyle ?? (compact ? replyStyles.tableBodyText : replyStyles.bodyText),
          headingMargin,
          weight && WEIGHT_STYLES[weight],
          align && align !== 'left' && { textAlign: align },
          quote && { color: c.secondary },
        ]}
      >
        {parts.map((part, i) => {
          if (i % 2 === 0) return prose(part)
          if (part.startsWith('\x60\x60') && part.endsWith('\x60\x60') && part.length > 4) {
            return (
              <Text
                key={i}
                style={[
                  styles.mono,
                  compact ? replyStyles.tableInlineCode : replyStyles.inlineCode,
                  { backgroundColor: inlineCodeBg, color: c.text },
                ]}
              >
                {'\u2009' + part.slice(2, -2).trim() + '\u2009'}
              </Text>
            )
          }
          if (part.startsWith('\x60'))
            return (
              <Text
                key={i}
                style={[
                  styles.mono,
                  compact ? replyStyles.tableInlineCode : replyStyles.inlineCode,
                  { backgroundColor: inlineCodeBg, color: c.text },
                ]}
              >
                {'\u2009' + part.slice(1, -1) + '\u2009'}
              </Text>
            )
          if (part.startsWith('\\(') && part.endsWith('\\)') && part.length > 4) {
            const formatted = formatLatexMath(part.slice(2, -2), false)
            return (
              <Text
                key={i}
                style={[replyStyles.inlineMath, { color: c.text }]}
              >
                {formatted || part.slice(2, -2)}
              </Text>
            )
          }
          if (part.startsWith('$') && part.endsWith('$') && part.length > 2) {
            const inner = part.slice(1, -1)
            if (looksLikeInlineDollarMath(inner)) {
              const formatted = formatLatexMath(inner, false)
              return (
                <Text
                  key={i}
                  style={[replyStyles.inlineMath, { color: c.text }]}
                >
                  {formatted || inner}
                </Text>
              )
            }
            return prose(part)
          }
          if (part.startsWith('![')) {
            const img = imageLink(part)
            if (img) {
              return (
                <InlineImageLinkText
                  key={i}
                  img={img}
                  onOpenFile={openFile}
                  onOpenLightBox={setInlineLightBox}
                />
              )
            }
            return prose(part)
          }
          if (part.startsWith('***') && part.endsWith('***') && part.length > 6) {
            return (
              <Text key={i} style={[replyStyles.bold, replyStyles.italic, { color: c.text }]}>
                {prose(part.slice(3, -3))}
              </Text>
            )
          }
          if (
            (part.startsWith('**') && part.endsWith('**') && part.length > 4) ||
            (part.startsWith('__') && part.endsWith('__') && part.length > 4)
          ) {
            const boldParts = parseBoldInlineSegments(part.slice(2, -2))
            return (
              <Text key={i} style={[replyStyles.bold, { color: c.text }]}>
                {boldParts.map((seg, j) =>
                  seg.kind === 'code' ? (
                    <Text
                      key={j}
                      style={[
                        styles.mono,
                        compact ? replyStyles.tableInlineCode : replyStyles.inlineCode,
                        replyStyles.bold,
                        { backgroundColor: inlineCodeBg, color: c.text },
                      ]}
                    >
                      {'\u2009' + seg.value + '\u2009'}
                    </Text>
                  ) : (
                    prose(seg.value)
                  ),
                )}
              </Text>
            )
          }
          if (part.startsWith('~~'))
            return (
              <Text key={i} style={[replyStyles.strike, { color: c.muted }]}>
                {prose(part.slice(2, -2))}
              </Text>
            )
          if (
            (part.startsWith('*') && part.endsWith('*') && part.length > 2) ||
            (part.startsWith('_') && part.endsWith('_') && part.length > 2)
          )
            return (
              <Text key={i} style={replyStyles.italic}>
                {prose(part.slice(1, -1))}
              </Text>
            )
          const link = webLink(part)
          if (link) {
            const strippedBold =
              link.label.startsWith('**') && link.label.endsWith('**') && link.label.length > 4
                ? link.label.slice(2, -2)
                : null
            const labelParts = parseBoldInlineSegments(strippedBold ?? link.label)
            return (
              <Text
                key={i}
                accessibilityRole="link"
                onLongPress={actions?.onLongPress}
                onPress={() => open(link.url)}
                style={[replyStyles.link, strippedBold ? replyStyles.bold : undefined, { color: c.accent }]}
              >
                {labelParts.map((seg, j) =>
                  seg.kind === 'code' ? (
                    <Text
                      key={j}
                      style={[
                        styles.mono,
                        compact ? replyStyles.tableInlineCode : replyStyles.inlineCode,
                        { backgroundColor: inlineCodeBg, color: c.accent },
                      ]}
                    >
                      {'\u2009' + seg.value + '\u2009'}
                    </Text>
                  ) : (
                    unescapeMarkdownText(seg.value)
                  ),
                )}
              </Text>
            )
          }
          const bare = bareWebUrl(part)
          if (bare) {
            return (
              <Text key={i}>
                <Text
                  accessibilityRole="link"
                  onLongPress={actions?.onLongPress}
                  onPress={() => open(bare.url)}
                  style={[replyStyles.link, { color: c.accent }]}
                >
                  {bare.url}
                </Text>
                {bare.trailing}
              </Text>
            )
          }
          const fl = fileLink(part)
          if (fl) {
            const lineSuffix =
              fl.line && !/(?::|#L)\d+(?:-L?\d+)?$/i.test(fl.displayName)
                ? fl.endLine && fl.endLine !== fl.line
                  ? `:${fl.line}-${fl.endLine}`
                  : `:${fl.line}`
                : ''
            return (
              <Text
                key={i}
                accessibilityRole="button"
                onLongPress={actions?.onLongPress}
                onPress={() => openFile(fl)}
                style={[replyStyles.fileLabel, { color: c.accent }]}
              >
                <View pointerEvents="none" collapsable={false} style={replyStyles.inlineIconWrap}>
                  {fl.isDir ? (
                    <Folder size={13.5} strokeWidth={1.9} color={c.accent} />
                  ) : (
                    <FileText size={13.5} strokeWidth={1.9} color={c.accent} />
                  )}
                </View>
                {'\u2009' + fl.displayName + lineSuffix}
              </Text>
            )
          }
          const al = artifactLink(part)
          if (al) {
            const resolved = artifactsById?.get(al.artifactId)
            const isImg = resolved ? isImageName(resolved.name, resolved.mimeType) : false
            return (
              <Text
                key={i}
                accessibilityRole="button"
                onLongPress={actions?.onLongPress}
                onPress={() => openArtifact(al)}
                style={[replyStyles.fileLabel, { color: c.accent }]}
              >
                <View pointerEvents="none" collapsable={false} style={replyStyles.inlineIconWrap}>
                  {isImg ? (
                    <ImageIcon size={13.5} strokeWidth={1.9} color={c.accent} />
                  ) : (
                    <FileText size={13.5} strokeWidth={1.9} color={c.accent} />
                  )}
                </View>
                {'\u2009' + (al.label || resolved?.name || al.artifactId)}
              </Text>
            )
          }
          return part
        })}
        {showCursor && <StreamingCursor inline />}
      </Txt>
      {inlineLightBox && (
        <ImageLightBox
          uri={inlineLightBox.uri}
          title={inlineLightBox.title}
          onClose={() => setInlineLightBox(null)}
        />
      )}
    </>
  )
})

const RichSpan = memo(function RichSpan(props: RichSpanProps) {
  if (!hasInlineMarkdownSyntax(props.text)) {
    return <PlainSpan {...props} />
  }
  return <FormattedSpan {...props} />
})

type TextSegment =
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; marker: string; indent: number; text: string; checked?: boolean }
  | { kind: 'image'; image: ImageLink }

const LIST_LINE_RE = /^([ \t]*)([-*+]|\d+\.)\s+(.*)$/
const STANDALONE_IMG_RE = /^[ \t]*!\[[^\]\n]{0,240}\]\((?:[^()\n]|\([^()\n]{1,80}\)){1,4096}\)[ \t]*$/
const TASK_ITEM_RE = /^\[( |x|X)\]\s+(.*)$/
const LIST_CONT_RE = /^[ \t]{2,}\S/

function lineStartsListOrImg(line: string): boolean {
  let i = 0
  const len = line.length
  while (i < len) {
    const ch = line.charCodeAt(i)
    if (ch !== 32 && ch !== 9) break
    i++
  }
  if (i >= len) return false
  const ch = line.charCodeAt(i)
  if (ch === 45 || ch === 42 || ch === 43) {
    // '-', '*', or '+' followed by whitespace
    return i + 1 < len && (line.charCodeAt(i + 1) === 32 || line.charCodeAt(i + 1) === 9)
  }
  if (ch === 33 && i + 1 < len && line.charCodeAt(i + 1) === 91) {
    // '!['
    return STANDALONE_IMG_RE.test(line)
  }
  if (ch >= 48 && ch <= 57) {
    return LIST_LINE_RE.test(line)
  }
  return false
}

function splitListSegments(raw: string, phoneReply: boolean): TextSegment[] {
  if (!raw.includes('\n')) {
    if (!lineStartsListOrImg(raw)) {
      const groups = phoneReply && replyParagraphs(raw)
      if (groups) return groups.map(text => ({ kind: 'paragraph', text }))
      return [{ kind: 'paragraph', text: raw }]
    }
  }
  const lines = raw.split(/\r?\n/)
  let hasListOrImg = false
  for (let i = 0; i < lines.length; i++) {
    if (lineStartsListOrImg(lines[i]!)) {
      hasListOrImg = true
      break
    }
  }
  if (!hasListOrImg) {
    return [{ kind: 'paragraph', text: raw }]
  }
  const segments: TextSegment[] = []
  let paragraph: string[] = []
  const flushParagraph = () => {
    if (paragraph.length) {
      segments.push({ kind: 'paragraph', text: paragraph.join('\n') })
      paragraph = []
    }
  }
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.startsWith('![')) {
      const img = imageLink(trimmed)
      if (
        img &&
        (img.kind === 'web' || img.kind === 'data' || img.kind === 'artifact' || (img.kind === 'host' && !!img.path))
      ) {
        flushParagraph()
        segments.push({ kind: 'image', image: img })
        continue
      }
    }
    const match = line.match(LIST_LINE_RE)
    if (match) {
      flushParagraph()
      const spaces = match[1]!.replace(/\t/g, '  ').length
      const marker = match[2] === '-' || match[2] === '*' || match[2] === '+' ? '•' : match[2]!
      let body = match[3]!
      let checked: boolean | undefined
      const task = marker === '•' ? body.match(TASK_ITEM_RE) : null
      if (task) {
        checked = task[1]!.toLowerCase() === 'x'
        body = task[2]!
      }
      segments.push({
        kind: 'list',
        marker,
        indent: Math.min(3, Math.floor(spaces / 2)) * 14,
        text: body,
        checked,
      })
    } else if (segments.at(-1)?.kind === 'list' && LIST_CONT_RE.test(line)) {
      const prev = segments.at(-1) as Extract<TextSegment, { kind: 'list' }>
      prev.text += '\n' + line.trim()
    } else {
      paragraph.push(line)
    }
  }
  flushParagraph()
  return segments
}

const StandaloneMarkdownImage = memo(function StandaloneMarkdownImage({ image }: { image: ImageLink }) {
  const { c, t, feedback } = useKit()
  const { detailWidth } = useLayoutMetrics()
  const imgCtx = useContext(ReplyImageContext)
  const onOpenFile = useContext(ReplyFileHandlerContext)
  const artifactsById = useContext(ReplyArtifactsContext)
  const [open, setOpen] = useState(false)
  const [ratio, setRatio] = useState<number | undefined>(undefined)
  useEffect(() => {
    setRatio(undefined)
  }, [image.src])
  const maxW = Math.min(280, Math.max(170, Math.min(detailWidth, 780) - 96))
  const maxH = 220
  const { imgW, imgH } = useMemo(() => {
    if (!ratio || !Number.isFinite(ratio) || ratio <= 0) {
      return { imgW: maxW, imgH: Math.min(maxH, Math.round((maxW * 180) / 260)) }
    }
    const clamped = Math.max(0.45, Math.min(2.4, ratio))
    if (clamped >= maxW / maxH) {
      return { imgW: maxW, imgH: Math.max(88, Math.round(maxW / clamped)) }
    }
    return { imgW: Math.max(96, Math.round(maxH * clamped)), imgH: maxH }
  }, [ratio, maxW, maxH])
  const hostTileSize = Math.min(260, Math.max(150, Math.min(detailWidth, 780) - 96))

  if (image.kind === 'artifact') {
    const resolved = image.artifactId ? artifactsById?.get(image.artifactId) : undefined
    const baseName = image.alt || resolved?.name || t('图片', 'Image')
    if (resolved && imgCtx && (resolved.dataUrl || resolved.path)) {
      return (
        <AttachmentImageTile
          hostId={imgCtx.hostId}
          conversationId={imgCtx.conversationId}
          name={baseName}
          path={resolved.path}
          inlineUri={resolved.dataUrl}
          online={imgCtx.online}
          size={hostTileSize}
          onFallbackPress={
            resolved.path && onOpenFile
              ? () =>
                  onOpenFile({
                    label: baseName,
                    path: resolved.path!,
                    displayName: baseName,
                    isDir: false,
                    rawTarget: resolved.path!,
                  })
              : undefined
          }
        />
      )
    }
    return (
      <View
        style={{
          alignSelf: 'flex-start',
          paddingHorizontal: 11,
          paddingVertical: 7,
          borderRadius: corners.pill,
          borderCurve: 'continuous',
          backgroundColor: c.surface,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: c.border,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
        }}
      >
        <ImageIcon size={13.5} strokeWidth={1.85} color={c.muted} />
        <Txt kind="meta" numberOfLines={1} style={{ color: c.secondary }}>
          {baseName}
        </Txt>
      </View>
    )
  }

  if (image.kind === 'host' && image.path) {
    const baseName = image.alt || image.path.split(/[\\/]/).filter(Boolean).pop() || t('图片', 'Image')
    const fallbackFile = onOpenFile
      ? () =>
          onOpenFile({
            label: baseName,
            path: image.path!,
            displayName: baseName,
            isDir: false,
            rawTarget: image.src,
          })
      : undefined
    if (imgCtx) {
      return (
        <AttachmentImageTile
          hostId={imgCtx.hostId}
          conversationId={imgCtx.conversationId}
          name={baseName}
          path={image.path}
          online={imgCtx.online}
          size={hostTileSize}
          onFallbackPress={fallbackFile}
        />
      )
    }
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={baseName}
        disabled={!fallbackFile}
        onPress={() => {
          feedback('select')
          fallbackFile?.()
        }}
        style={({ pressed }) => ({
          alignSelf: 'flex-start',
          paddingHorizontal: 11,
          paddingVertical: 7,
          borderRadius: corners.pill,
          borderCurve: 'continuous',
          backgroundColor: pressed ? c.hover : c.surface,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: c.border,
        })}
      >
        <Txt kind="meta" numberOfLines={1} style={[replyStyles.fileLabel, { color: c.accent }]}>
          {baseName}
        </Txt>
      </Pressable>
    )
  }

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={image.alt || t('查看图片', 'View image')}
        onPress={() => {
          feedback('select')
          setOpen(true)
        }}
        style={({ pressed }) => ({
          borderRadius: corners.field,
          borderCurve: 'continuous',
          overflow: 'hidden',
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: c.border,
          backgroundColor: c.surface,
          alignSelf: 'flex-start',
          maxWidth: '100%',
          opacity: pressed ? 0.88 : 1,
        })}
      >
        <Image
          source={{ uri: image.src }}
          resizeMode="cover"
          onLoad={({ nativeEvent }) => {
            const w = nativeEvent?.source?.width
            const h = nativeEvent?.source?.height
            if (w && h && w > 0 && h > 0) {
              const next = w / h
              setRatio((prev) => (prev !== undefined && Math.abs(prev - next) < 0.01 ? prev : next))
            }
          }}
          style={{ width: imgW, height: imgH }}
        />
      </Pressable>
      {open && <ImageLightBox uri={image.src} title={image.alt} onClose={() => setOpen(false)} />}
    </>
  )
})

const RichBlock = memo(function RichBlock({
  text,
  quote,
  phoneReply = false,
  showCursor,
}: {
  text: string
  quote?: boolean
  phoneReply?: boolean
  showCursor?: boolean
}) {
  const { c } = useKit()
  const segments = useMemo(() => splitListSegments(text, phoneReply), [text, phoneReply])
  if (segments.length === 1 && segments[0]!.kind === 'paragraph') {
    return <RichSpan text={segments[0]!.text} quote={quote} showCursor={showCursor} />
  }
  const lastIdx = segments.length - 1
  const needsFallbackCursor = Boolean(showCursor && (lastIdx < 0 || segments[lastIdx]!.kind === 'image'))
  return (
    <View style={replyStyles.blockStack}>
      {segments.map((seg, i) => {
        const segCursor = Boolean(showCursor && i === lastIdx)
        return seg.kind === 'paragraph' ? (
          <RichSpan key={i} text={seg.text} quote={quote} showCursor={segCursor} />
        ) : seg.kind === 'image' ? (
          <StandaloneMarkdownImage key={i} image={seg.image} />
        ) : (
          <View
            key={i}
            style={seg.indent ? [replyStyles.listRow, { paddingStart: seg.indent }] : replyStyles.listRow}
          >
            {seg.checked !== undefined ? (
              <View style={replyStyles.checkboxWrap}>
                {seg.checked ? (
                  <CheckSquare size={16} strokeWidth={1.85} color={c.success} />
                ) : (
                  <Square size={16} strokeWidth={1.75} color={c.muted} />
                )}
              </View>
            ) : (
              <Txt
                style={[
                  seg.marker === '•' ? replyStyles.bulletMarker : replyStyles.orderedMarker,
                  { color: c.muted },
                ]}
              >
                {seg.marker}
              </Txt>
            )}
            <View style={seg.checked ? replyStyles.listBodyChecked : replyStyles.listBody}>
              <RichSpan text={seg.text} quote={quote} showCursor={segCursor} />
            </View>
          </View>
        )
      })}
      {needsFallbackCursor && (
        <View style={replyStyles.cursorRow}>
          <StreamingCursor />
        </View>
      )}
    </View>
  )
})

type TableChoice = [column: number, row: number]
type TableState = {
  part: 'a' | 'b'
  picks?: Record<string, TableChoice>
  save?: (id: string, choice?: TableChoice) => void
}
type Projection = { tableId?: string; tables?: TableState }
function MetricTabs({
  columns,
  active,
  select,
}: {
  columns: ReturnType<typeof tableMetrics>
  active: number
  select: (column: number) => void
}) {
  const { c, feedback, t } = useKit()
  const reserveSwipe = useContext(ReservePaneSwipe)
  const strip = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const width = useRef(0)
  const positions = useRef(new Map<number, { x: number; width: number }>())
  const reveal = () => {
    const tab = positions.current.get(active)
    if (width.current && tab)
      strip.current?.scrollTo({ x: Math.max(0, tab.x + tab.width / 2 - width.current / 2), animated: false })
  }
  useEffect(reveal, [active])
  return (
    <ScrollView
      horizontal
      onTouchStart={reserveSwipe}
      directionalLockEnabled
      nestedScrollEnabled
      showsHorizontalScrollIndicator={false}
      ref={strip}
      onLayout={({ nativeEvent: { layout } }) => {
        width.current = layout.width
        reveal()
      }}
      onContentSizeChange={reveal}
      style={{ flexGrow: 0 }}
      contentContainerStyle={{ alignItems: 'center' }}
    >
      <View style={{ backgroundColor: c.soft, padding: 3, borderRadius: corners.pill, flexDirection: 'row' }}>
        {Array.from(columns, ([column, data]) => {
          const selected = active === column
          return (
            <Pressable
              key={column}
              onLayout={({ nativeEvent: { layout } }) => {
                positions.current.set(column, layout)
                if (selected) reveal()
              }}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              accessibilityLabel={(data.type === 'line' ? t('查看走势', 'Show trend for ') : t('对比', 'Compare ')) + data.title}
              onPress={() => {
                if (!selected) {
                  feedback('select')
                  select(column)
                }
              }}
              style={({ pressed }) => ({
                borderRadius: corners.pill,
                justifyContent: 'center',
                minHeight: 44,
                paddingHorizontal: 14,
                borderWidth: StyleSheet.hairlineWidth,
                borderColor: selected ? c.border : 'transparent',
                backgroundColor: selected ? c.card : 'transparent',
                opacity: pressed ? 0.65 : 1,
              })}
            >
              <Text style={{ color: selected ? c.accent : c.secondary, fontSize: 14, fontWeight: '600' }}>
                {data.title}
              </Text>
            </Pressable>
          )
        })}
      </View>
    </ScrollView>
  )
}
const Table = memo(function Table({
  rows,
  rawBody,
  active = false,
  tableId,
  tables,
}: {
  rows: string[][]
  rawBody: string
  active?: boolean
} & Projection) {
  const { c, dark, feedback, notice, t } = useKit()
  const reserveSwipe = useContext(ReservePaneSwipe)
  const references = useContext(References)
  const { fontScale } = useWindowDimensions()
  const { detailWidth } = useLayoutMetrics()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1600)
    return () => clearTimeout(timer)
  }, [copied])
  // Keep metric chart conversion dormant while the table is still streaming so
  // numeric tables never flicker chart controls on/off mid-sentence.
  const [dataRows, layoutRows] = useMemo(() => {
    if (!references || !rawBody.includes(references.marker)) return [rows, rows]
    const project = (view: 'data' | 'measure') =>
      rows.map(row => row.map(cell => citationCell(cell, references, view)))
    return [project('data'), project('measure')]
  }, [rows, rawBody, references])
  const metrics = useMemo(() => (active ? EMPTY_METRICS : tableMetrics(dataRows)), [dataRows, active])
  const alignments = useMemo(() => tableAlignments(rawBody), [rawBody])
  const initial = tableId ? tables?.picks?.[tableId] : undefined
  const [picked, setPick] = useState<TableChoice | undefined>(initial)
  const dirty = useRef(false)
  const series = !active && picked ? metrics.get(picked[0]) : undefined
  const select = (choice?: TableChoice) => {
    setPick(choice)
    if (!tableId || !tables) return
    if (tables.save) tables.save(tableId, choice)
    else dirty.current = true
  }
  const column = initial?.[0],
    index = initial?.[1]
  // An optimistic tap must not be reset by an unchanged persisted value.
  useEffect(() => {
    if (!dirty.current) setPick(column == null || index == null ? undefined : [column, index])
  }, [column, index, tableId])
  useEffect(() => {
    if (!dirty.current || !tableId || !tables?.save) return
    dirty.current = false
    if (!picked || (series && picked[1] < series.items.length)) tables.save(tableId, picked)
    else setPick(undefined)
  }, [picked, series, tableId, tables])
  const { compact, columns } = useMemo(() => tableLayout(layoutRows, fontScale, metrics), [layoutRows, fontScale, metrics])
  const stickyWidthsRef = useRef<{ cols: number; widths: number[] }>({ cols: 0, widths: [] })
  const stabilizedWidths = useMemo(() => {
    const raw = columns.map((col) => col.width)
    if (!active) {
      stickyWidthsRef.current = { cols: raw.length, widths: raw }
      return raw
    }
    const prev = stickyWidthsRef.current
    const next =
      prev.cols === raw.length
        ? raw.map((w, idx) => Math.max(w, prev.widths[idx] ?? w))
        : raw
    stickyWidthsRef.current = { cols: next.length, widths: next }
    return next
  }, [columns, active])
  const fallbackColWidth = Math.ceil(116 * Math.max(1, fontScale))
  const estimatedArea = Math.max(240, Math.floor(Math.min(detailWidth, 780) - 40))
  const [area, measure] = useState(estimatedArea)
  const fit = metrics.size ? metricWidths : proseWidths
  const fitted = area > 0 ? fit(stabilizedWidths, area - 2, fontScale) : undefined
  const fill = metrics.size > 0
  const tight = fill && fitted && fitted[1] < stabilizedWidths[1]
  const totalWidth = (fitted ?? stabilizedWidths).reduce((sum, value) => sum + value, 0)
  const overflow = area > 0 ? totalWidth > area - 2 : false
  const bodyRowCount = Math.max(0, rows.length - 1)
  const copyTable = useCallback(() => {
    const text = copyCitedTable(rawBody, references, tableId).trim()
    if (!text) return
    Clipboard.setStringAsync(text)
      .then(() => {
        setCopied(true)
        feedback('confirm')
        notice(t('已复制表格', 'Table copied'))
      })
      .catch(() => notice(t('复制失败', 'Could not copy')))
  }, [rawBody, references, tableId, feedback, notice, t])
  if (series && picked) {
    const tabs =
      metrics.size > 1 && new Set(Array.from(metrics.values(), (data) => data.title)).size === metrics.size
    return (
      <VisualCard
        visual={series}
        animate
        focus={picked[1]}
        heading={
          tabs ? (
            <MetricTabs columns={metrics} active={picked[0]} select={(column) => select([column, picked[1]])} />
          ) : undefined
        }
        onPlot={(index, showTable) => select(showTable ? undefined : [picked[0], index])}
      />
    )
  }
  const headerBg = dark ? CODE_HEADER_BG_DARK : CODE_HEADER_BG_LIGHT
  const stripeBg = dark ? TABLE_STRIPE_DARK : TABLE_STRIPE_LIGHT
  const cellDivider = dark ? TABLE_CELL_DIVIDER_DARK : TABLE_CELL_DIVIDER_LIGHT
  const tableLabel = active && bodyRowCount === 0
    ? t('生成表格…', 'Building table…')
    : t(`表格 · ${bodyRowCount} 行`, `Table · ${bodyRowCount} ${bodyRowCount === 1 ? 'row' : 'rows'}`)
  return (
    <View
      onLayout={(e) => {
        const next = Math.floor(e.nativeEvent.layout.width)
        if (next > 0) measure((prev) => (Math.abs(prev - next) > 2 ? next : prev))
      }}
      style={[
        replyStyles.tableCard,
        {
          backgroundColor: c.card,
          borderColor: active ? c.softLine : c.border,
        },
      ]}
    >
      <View
        style={[
          styles.row,
          replyStyles.tableHeader,
          { backgroundColor: headerBg, borderColor: c.border },
        ]}
      >
        {active ? (
          <ThinkingOrb size={13} color={c.accent} />
        ) : (
          <Table2 size={14} strokeWidth={1.75} color={c.muted} />
        )}
        <Txt kind="meta" numberOfLines={1} style={[replyStyles.tableTitle, { color: c.muted }]}>
          {tableLabel}
        </Txt>
        {!active && (
          <IconButton
            icon={copied ? Check : Copy}
            size={14.5}
            compact
            color={copied ? c.success : c.muted}
            label={t('复制表格', 'Copy table')}
            onPress={copyTable}
          />
        )}
      </View>
      <ScrollView
        horizontal
        onTouchStart={reserveSwipe}
        nestedScrollEnabled
        directionalLockEnabled
        showsHorizontalScrollIndicator={overflow}
        persistentScrollbar={overflow}
        contentContainerStyle={{ flexGrow: 1 }}
      >
        <View style={{ flexGrow: 1 }}>
          {rows.map((row, i) => {
            const isHeader = i === 0
            const isActiveTailRow = active && i === rows.length - 1 && i > 0
            const rowBg = isHeader ? c.surface : i % 2 === 0 ? stripeBg : c.card
            return (
              <View
                key={i}
                style={[
                  replyStyles.tableRow,
                  {
                    backgroundColor: rowBg,
                    borderTopWidth: isHeader ? 0 : StyleSheet.hairlineWidth,
                    borderColor: c.border,
                  },
                ]}
              >
                {row.map((rawCell, j) => {
                  const text = isActiveTailRow ? sanitizeStreamingInlineMarkdown(rawCell) : rawCell
                  const metric = metrics.get(j)
                  const column = columns[j]
                  const colAlign: TableAlignment = metric ? 'right' : (alignments?.[j] ?? 'left')
                  const alignItems: 'flex-start' | 'center' | 'flex-end' =
                    colAlign === 'right' ? 'flex-end' : colAlign === 'center' ? 'center' : 'flex-start'
                  const cell = [
                    replyStyles.tableCell,
                    { flexGrow: 1 },
                    (compact || !!fitted) && { paddingHorizontal: tight ? 6 : 9 },
                    {
                      width: fitted?.[j] ?? stabilizedWidths[j] ?? fallbackColWidth,
                      borderLeftWidth: j ? StyleSheet.hairlineWidth : 0,
                      justifyContent: 'center' as const,
                      alignItems,
                      borderColor: cellDivider,
                    },
                  ]
                  if (isHeader && metric) {
                    const ordered = metric.type === 'line'
                    const Chart = ordered ? ChartNoAxesCombined : ChartNoAxesColumn
                    const label = (ordered ? t('查看走势', 'Show trend for ') : t('对比', 'Compare ')) + metric.title
                    const showMetric = () => {
                      feedback('select')
                      select([j, chartFocus(metric)])
                    }
                    // Keep citation taps separate from the chart action.
                    if (references && text.includes(references.marker)) {
                      return (
                        <View key={j} style={[cell, { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center' }]}>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={label}
                            onPress={showMetric}
                            style={({ pressed }) => ({ paddingRight: 5, minHeight: 40, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
                          >
                            <Chart size={compact ? 13 : 14.5} color={c.accent} />
                          </Pressable>
                          <View style={{ flexShrink: 1 }}>
                            <RichSpan text={text} compact align={colAlign} weight="600" />
                          </View>
                        </View>
                      )
                    }
                    return (
                      <Pressable
                        key={j}
                        accessibilityRole="button"
                        accessibilityLabel={label}
                        onPress={showMetric}
                        style={({ pressed }) => [
                          cell,
                          {
                            flexDirection: 'row',
                            justifyContent: 'flex-end',
                            alignItems: 'center',
                            gap: 5,
                            minHeight: 40,
                            opacity: pressed ? 0.6 : 1,
                          },
                        ]}
                      >
                        <Chart size={compact ? 13 : 14.5} color={c.accent} />
                        <View style={{ flexShrink: 1, alignItems: 'flex-end' }}>
                          <Text style={{ color: c.accent, fontSize: 13.5, fontWeight: '600' }}>{column.label}</Text>
                          {!!column.detail && (
                            <Text style={{ color: c.secondary, fontSize: 11.5 }}>{column.detail}</Text>
                          )}
                        </View>
                      </Pressable>
                    )
                  }
                  return (
                    <View key={j} style={cell}>
                      <RichSpan text={text} compact align={colAlign} weight={isHeader ? '600' : undefined} />
                    </View>
                  )
                })}
              </View>
            )
          })}
        </View>
      </ScrollView>
    </View>
  )
})

const HrPart = memo(function HrPart() {
  const { c } = useKit()
  return <View style={[replyStyles.hr, { backgroundColor: c.border }]} />
})

const QuotePart = memo(function QuotePart({ body, showCursor }: { body: string; showCursor?: boolean }) {
  const { c, t } = useKit()
  const alert = useMemo(() => parseQuoteAlert(body), [body])
  if (alert) {
    const meta: Record<QuoteAlertKind, { Icon: typeof Info; color: string; label: string }> = {
      note: { Icon: Info, color: c.accent, label: t('提示', 'Note') },
      tip: { Icon: Lightbulb, color: c.success, label: t('技巧', 'Tip') },
      important: { Icon: Sparkles, color: c.indigo, label: t('重要', 'Important') },
      warning: { Icon: AlertTriangle, color: c.warning, label: t('注意', 'Warning') },
      caution: { Icon: OctagonAlert, color: c.danger, label: t('警告', 'Caution') },
    }
    const { Icon, color, label } = meta[alert.kind]
    return (
      <View
        style={[
          replyStyles.alertCard,
          {
            backgroundColor: c.surface,
            borderColor: c.border,
            borderLeftColor: color,
          },
        ]}
      >
        <View style={replyStyles.alertHeader}>
          <Icon size={14} strokeWidth={2} color={color} />
          <Txt kind="meta" style={[replyStyles.alertTitle, { color }]}>
            {label}
          </Txt>
        </View>
        {!!alert.body && <RichBlock text={alert.body} showCursor={showCursor} />}
      </View>
    )
  }
  return (
    <View style={[replyStyles.quote, { borderLeftColor: c.border }]}>
      <RichBlock text={body} quote showCursor={showCursor} />
    </View>
  )
})

const MathPart = memo(function MathPart({
  body,
  active = false,
  showCursor = false,
}: {
  body: string
  active?: boolean
  showCursor?: boolean
}) {
  const { c, dark, t, feedback, notice } = useKit()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1600)
    return () => clearTimeout(timer)
  }, [copied])
  const rendered = useMemo(() => formatLatexMath(body, true), [body])
  const copyLatex = useCallback(() => {
    const raw = body.trim()
    if (!raw) return
    Clipboard.setStringAsync(raw)
      .then(() => {
        setCopied(true)
        feedback('confirm')
        notice(t('已复制公式源码', 'LaTeX copied'))
      })
      .catch(() => notice(t('复制失败', 'Could not copy')))
  }, [body, feedback, notice, t])
  const headerBg = dark ? CODE_HEADER_BG_DARK : CODE_HEADER_BG_LIGHT
  return (
    <View
      style={[
        replyStyles.mathCard,
        {
          backgroundColor: c.surface,
          borderColor: active ? c.softLine : c.border,
        },
      ]}
    >
      <View
        style={[
          styles.row,
          replyStyles.codeHeader,
          { backgroundColor: headerBg, borderColor: c.border },
        ]}
      >
        {active ? (
          <ThinkingOrb size={13} color={c.accent} />
        ) : (
          <Sigma size={14} strokeWidth={1.75} color={c.muted} />
        )}
        <Txt kind="meta" numberOfLines={1} style={[replyStyles.codeLang, { color: c.muted }]}>
          {t('公式', 'Math')}
        </Txt>
        {!active && !!body.trim() && (
          <IconButton
            icon={copied ? Check : Copy}
            size={14.5}
            compact
            color={copied ? c.success : c.muted}
            label={t('复制公式源码', 'Copy LaTeX')}
            onPress={copyLatex}
          />
        )}
      </View>
      <ScrollView
        horizontal
        nestedScrollEnabled
        directionalLockEnabled
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={replyStyles.mathBodyPad}
      >
        <Txt kind="body" selectable style={[replyStyles.mathDisplayText, { color: c.text }]}>
          {rendered || body}
          {showCursor && <StreamingCursor inline />}
        </Txt>
      </ScrollView>
    </View>
  )
})

const DetailsDisclosure = memo(function DetailsDisclosure({ body, card = false }: { body: string; card?: boolean }) {
  const { c, t, feedback, notice } = useKit()
  const [open, setOpen] = useState(false)
  const trimmed = body.trim()
  const copy = useCallback(() => {
    if (!trimmed) return
    Clipboard.setStringAsync(trimmed)
      .then(() => {
        feedback('confirm')
        notice(card ? t('已复制原始数据', 'Data copied') : t('已复制错误详情', 'Error details copied'))
      })
      .catch(() => notice(t('复制失败', 'Could not copy')))
  }, [trimmed, feedback, notice, t, card])
  return (
    <View style={{ gap: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
        onPress={() => {
          feedback('select')
          setOpen((v) => !v)
        }}
        style={({ pressed }) => [
          styles.row,
          {
            alignSelf: 'flex-start',
            gap: 6,
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: corners.pill,
            borderCurve: 'continuous',
            backgroundColor: pressed ? c.hover : c.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: c.border,
          },
        ]}
      >
        <AlertCircle size={13} strokeWidth={1.85} color={c.muted} />
        <Txt kind="meta" style={{ fontSize: 12.5, fontWeight: '500', color: c.secondary }}>
          {card ? t('查看未能显示的卡片数据', 'View unrendered card data') : t('查看错误详情', 'Error details')}
        </Txt>
        <ChevronRight
          size={12.5}
          strokeWidth={2}
          color={c.muted}
          style={open ? { transform: [{ rotate: '90deg' }] } : undefined}
        />
      </Pressable>
      {open && !!trimmed && (
        <View
          style={{
            backgroundColor: c.surface,
            borderRadius: corners.inset,
            borderCurve: 'continuous',
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: c.border,
            paddingHorizontal: 12,
            paddingVertical: 10,
            gap: 8,
          }}
        >
          <View style={[styles.row, { justifyContent: 'space-between', gap: 8 }]}>
            <Txt kind="meta" style={{ fontSize: 11.5, color: c.muted }}>
              {card ? t('原始数据', 'Original data') : t('诊断信息', 'Diagnostics')}
            </Txt>
            <IconButton icon={Copy} size={13.5} compact color={c.muted} label={t('复制', 'Copy')} onPress={copy} />
          </View>
          <Txt kind="mono" selectable style={{ fontSize: 12, lineHeight: 17.5, color: c.secondary }}>
            {trimmed}
          </Txt>
        </View>
      )}
    </View>
  )
})

const CodePart = memo(function CodePart({ block, active = false }: { block: Block; active?: boolean }) {
  const reserveSwipe = useContext(ReservePaneSwipe)
  const { c, dark, t, feedback, notice } = useKit()
  const [copied, setCopied] = useState(false)
  const [wrapped, setWrapped] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1600)
    return () => clearTimeout(timer)
  }, [copied])

  const displayBody = useMemo(
    () => (active ? trimStreamingCodeBody(block.body) : block.body),
    [active, block.body],
  )
  const langLower = (block.language || '').trim().toLowerCase()
  const previewKind: 'html' | 'svg' | undefined =
    block.kind === 'code' && !active
      ? langLower === 'svg' || (langLower === 'xml' && /<svg[\s>]/i.test(displayBody))
        ? 'svg'
        : langLower === 'html'
          ? 'html'
          : undefined
      : undefined
  const tokens = useMemo(
    () =>
      block.kind === 'code' && (!active || displayBody.length <= MAX_LIVE_HIGHLIGHT_CHARS)
        ? highlightCode(displayBody, block.language, { cache: !active })
        : null,
    [block.kind, displayBody, block.language, active],
  )
  const tokenStyles = syntaxTokenStyles(dark)

  const copy = useCallback(() => {
    Clipboard.setStringAsync(displayBody)
      .then(() => {
        setCopied(true)
        feedback('confirm')
        notice(t('已复制', 'Copied'))
      })
      .catch(() => notice(t('复制失败', 'Could not copy')))
  }, [displayBody, feedback, notice, t])

  const toggleWrap = useCallback(() => {
    feedback('select')
    setWrapped((v) => !v)
  }, [feedback])

  const openPreview = useCallback(() => {
    feedback('select')
    setPreviewOpen(true)
  }, [feedback])

  const closePreview = useCallback(() => setPreviewOpen(false), [])

  const codeText = (
    <Txt kind="mono" selectable style={replyStyles.codeText}>
      {tokens
        ? tokens.map((tok, idx) => {
            const style = tokenStyles[tok.kind]
            return style ? (
              <Text key={idx} style={style}>
                {tok.text}
              </Text>
            ) : (
              tok.text
            )
          })
        : displayBody}
    </Txt>
  )

  const languageLabel = block.language?.trim() ? formatCodeLanguage(block.language) : 'Code'
  const codeHeaderBg = dark ? CODE_HEADER_BG_DARK : CODE_HEADER_BG_LIGHT

  return (
    <>
      <View
        style={[
          replyStyles.codeCard,
          {
            backgroundColor: c.surface,
            borderColor: active ? c.softLine : c.border,
          },
        ]}
      >
        <View
          style={[
            styles.row,
            replyStyles.codeHeader,
            { backgroundColor: codeHeaderBg, borderColor: c.border },
          ]}
        >
          {active ? (
            <ThinkingOrb size={13} color={c.accent} />
          ) : (
            <Code size={14} strokeWidth={1.75} color={c.muted} />
          )}
          <Txt kind="mono" numberOfLines={1} style={[replyStyles.codeLang, { color: c.muted }]}>
            {languageLabel}
          </Txt>
          <View style={replyStyles.codeActions}>
            {previewKind && (
              <IconButton
                icon={Eye}
                size={15}
                compact
                color={c.accent}
                label={t('预览渲染', 'Preview')}
                onPress={openPreview}
              />
            )}
            <IconButton
              icon={WrapText}
              size={14.5}
              compact
              color={wrapped ? c.accent : c.muted}
              label={t('自动换行', 'Toggle wrap')}
              onPress={toggleWrap}
            />
            <IconButton
              icon={copied ? Check : Copy}
              size={15}
              compact
              color={copied ? c.success : c.muted}
              label={t('复制代码', 'Copy code')}
              onPress={copy}
            />
          </View>
        </View>
        {wrapped ? (
          <View style={replyStyles.codeBodyPad}>{codeText}</View>
        ) : (
          <ScrollView
            horizontal
            onTouchStart={reserveSwipe}
            nestedScrollEnabled
            directionalLockEnabled
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={replyStyles.codeBodyPad}
          >
            {codeText}
          </ScrollView>
        )}
      </View>
      {previewOpen && previewKind && (
        <CodePreviewSheet kind={previewKind} source={block.body} onClose={closePreview} />
      )}
    </>
  )
})

const TablePart = memo(function TablePart({
  block,tableId,tables,
  active = false,
  showCursor = false,
}: {
  block: Block
  active?: boolean
  showCursor?: boolean
} & Projection) {
  const rows = useMemo(
    () => (active ? (streamingTableRows(block.body) ?? tableRows(block.body)) : tableRows(block.body)),
    [block.body, active],
  )
  if (rows) {
    return (
      <View style={replyStyles.blockStack}>
        <Table rows={rows} rawBody={block.body} active={active} tableId={tableId} tables={tables} />
        {showCursor && <View style={replyStyles.cursorRow}>
          <StreamingCursor />
        </View>}
      </View>
    )
  }
  return <CodePart block={block} active={active} />
})

const Part = memo(function Part({
  block,tableId,tables,
  phoneReply = false,
  first = false,
  active = false,
  showCursor = false,
}: {
  block: Block
  phoneReply?: boolean
  first?: boolean
  active?: boolean
  showCursor?: boolean
} & Projection) {
  if (block.kind === 'hr') {
    if (!showCursor) return <HrPart />
    return (
      <View style={replyStyles.blockStack}>
        <HrPart />
        <View style={replyStyles.cursorRow}>
          <StreamingCursor />
        </View>
      </View>
    )
  }
  if (block.kind === 'table') return <TablePart block={block} tableId={tableId} tables={tables} active={active} showCursor={showCursor} />
  if (block.kind === 'math') return <MathPart body={block.body} active={active} showCursor={showCursor} />
  if (block.kind === 'code') {
    if (isErrorDetailsFence(block.language)) return <DetailsDisclosure body={block.body} />
    if (phoneReply && block.language?.toLowerCase() === 'kivio' && /^\s*\{/.test(block.body))
      return <DetailsDisclosure body={block.body} card />
    return <CodePart block={block} active={active} />
  }
  const renderedBody = active ? sanitizeStreamingInlineMarkdown(block.body) : block.body
  if (block.kind === 'quote') return <QuotePart body={renderedBody} showCursor={showCursor} />
  if (block.kind === 'heading') {
    return (
      <RichSpan
        text={renderedBody}
        headingLevel={block.level || 2}
        headingTop={!first}
        showCursor={showCursor}
      />
    )
  }
  return <RichBlock text={renderedBody} phoneReply={phoneReply} showCursor={showCursor} />
})

export const Reply = memo(function Reply({ body, streaming = false, tables, textActions, references }: {
  body: string; streaming?: boolean; tables?: TableState; textActions?: ReplyTextActions
  references?: ReplyReferences
}) {
  const read = useMemo(createReader, [])
  const blocks = read(body, streaming)
  const lastIndex = blocks.length - 1
  const lastBlock = lastIndex >= 0 ? blocks[lastIndex] : undefined
  const showTrailingCursor = streaming && lastBlock?.kind !== 'code'
  let tableCount=0
  return (
    <ProseActions.Provider value={textActions}>
      <References.Provider value={references}>
        <View style={replyStyles.root}>
          {blocks.map((block, index) => (
            <Part
              key={block.start}
              block={block}
              phoneReply={!!tables}
              tables={block.kind==='table'?tables:undefined}
              tableId={block.kind==='table'&&tables&&tableCount<8?tables.part+tableCount++:undefined}
              first={index === 0}
              active={streaming && index === lastIndex}
              showCursor={showTrailingCursor && index === lastIndex}
            />
          ))}
          {showTrailingCursor && blocks.length === 0 && (
            <View style={replyStyles.cursorRow}>
              <StreamingCursor />
            </View>
          )}
        </View>
      </References.Provider>
    </ProseActions.Provider>
  )
})
