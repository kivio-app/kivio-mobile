import { useCallback, useState } from 'react'
import { Linking, StyleSheet, Text, View } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { ArrowUpRight, ChevronDown, ChevronRight, Copy, Globe } from 'lucide-react-native'
import { corners } from './corners'
import { useKit, type Translate } from './kit'
import { MotionPress as Pressable } from './pressMotion'
import { usePrompt } from './prompts'
import { directCitation, type PhoneCitation } from './phoneCitations'

// Plain Markdown and old activity entries still require confirmation. Only a
// native citation can open its checked original URL directly on a user tap.
export function useOpenReplyLink() {
  const { t, notice } = useKit()
  const ask = usePrompt()
  return useCallback((source: string | PhoneCitation) => {
    const url = typeof source === 'string' ? source : source.url
    const open = () => Linking.openURL(url).catch(() => notice(t('无法打开链接', 'Cannot open link')))
    if (typeof source !== 'string' && directCitation(source)) {
      void open()
      return
    }
    ask(t('在浏览器打开？', 'Open in browser?'), url, [
      { text: t('取消', 'Cancel'), style: 'cancel' },
      { text: t('打开', 'Open'), onPress: open },
    ])
  }, [ask, t, notice])
}

export function citationLabel(source: PhoneCitation, t: Translate) {
  return [t('来源', 'Source') + ' ' + source.id, source.host, source.title !== source.host && source.title]
    .filter(Boolean).join(' · ')
}

function sourceKind(kind: PhoneCitation['kind'], t: Translate) {
  switch (kind) {
    case 'body': return t('原文', 'Page text')
    case 'snippet': return t('摘要', 'Snippet')
    case 'title': return t('仅标题', 'Title only')
    default: return t('链接', 'Link')
  }
}

export function PhoneSources({ sources, showSingle = false }: {
  sources: readonly PhoneCitation[]
  showSingle?: boolean
}) {
  const { c, t, feedback, notice } = useKit()
  // Keep one partial result directly reachable while the app asks for help.
  // Respect an explicit collapse when the task or review changes state.
  const [choice, setExpanded] = useState<boolean>()
  const expanded = choice ?? (showSingle && sources.length === 1)
  const open = useOpenReplyLink()
  if (!sources.length) return null
  const Chevron = expanded ? ChevronDown : ChevronRight
  const count = t(`${sources.length} 个来源`, `${sources.length} ${sources.length === 1 ? 'source' : 'sources'}`)
  const hosts = Array.from(new Set(sources.map(source => source.host))).slice(0, 2).join(' · ')
  return (
    <View style={[styles.card, { borderColor: c.border }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={count}
        accessibilityState={{ expanded }}
        onPress={() => {
          feedback('select')
          setExpanded(!expanded)
        }}
        style={({ pressed }) => [styles.header, { backgroundColor: pressed ? c.hover : c.surface }]}
      >
        <Globe size={15} color={c.secondary} />
        <Text numberOfLines={1} style={[styles.count, { color: c.text }]}>{count}</Text>
        <Text numberOfLines={1} style={[styles.hosts, { color: c.secondary }]}>{expanded ? '' : hosts}</Text>
        <Chevron size={16} color={c.secondary} />
      </Pressable>
      {expanded && sources.map(source => {
        const label = sourceKind(source.kind, t)
        const title = source.title || source.host
        const hasTitle = title !== source.host
        return (
          <View key={source.id} style={[styles.row, { borderTopColor: c.border }]}>
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={citationLabel(source, t) + ' · ' + label}
              onPress={() => open(source)}
              style={({ pressed }) => [styles.link, { opacity: pressed ? 0.6 : 1 }]}
            >
              <Text style={[styles.number, { color: c.accent }]}>{source.id}</Text>
              <View style={styles.detail}>
                {hasTitle && <Text numberOfLines={2} style={[styles.title, { color: c.text }]}>{title}</Text>}
                <View style={styles.meta}>
                  <Text numberOfLines={1} style={[styles.host, hasTitle ? { color: c.secondary } : [styles.title, { color: c.text }]]}>{source.host}</Text>
                  <ArrowUpRight color={c.secondary} size={12} />
                  <Text style={[styles.kind, { color: c.secondary, backgroundColor: c.surface }]}>{label}</Text>
                </View>
              </View>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('复制来源链接', 'Copy source link') + ' · ' + source.id + ' · ' + source.host}
              onPress={() => Clipboard.setStringAsync(source.url)
                .then(() => notice(t('已复制链接', 'Link copied')))
                .catch(() => notice(t('复制失败', 'Could not copy')))}
              style={({ pressed }) => [styles.copy, { opacity: pressed ? 0.6 : 1 }]}
            >
              <Copy size={16} color={c.secondary} />
            </Pressable>
          </View>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    maxWidth: '100%', borderRadius: corners.field, borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden',
  },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: 12, paddingVertical: 7, gap: 8 },
  count: { fontSize: 14, fontWeight: '600', flexShrink: 1 },
  hosts: { flex: 1, minWidth: 0, fontSize: 12 },
  row: { flexDirection: 'row', alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth },
  link: { flex: 1, flexDirection: 'row', minHeight: 48, gap: 8, paddingLeft: 12, paddingVertical: 10 },
  number: { fontSize: 13, fontWeight: '600', lineHeight: 20, fontVariant: ['tabular-nums'] },
  detail: { flex: 1, minWidth: 0, gap: 4 },
  title: { fontSize: 14, lineHeight: 20, fontWeight: '500' },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  host: { flexShrink: 1, fontSize: 12 },
  kind: { flexShrink: 1, fontSize: 11.5, borderRadius: corners.inset, paddingHorizontal: 6, paddingVertical: 2 },
  copy: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
})
