import React, { useRef, useState } from 'react'
import { Keyboard, StyleSheet, Text, TextInput, View } from 'react-native'
import { ArrowDownAZ, Network, Plus, Search, X } from 'lucide-react-native'
import type { PhoneView } from '../../modules/kivio-agent'
import { ModelBrandIcon } from './brandIcons'
import { corners } from './corners'
import { IconButton, Sheet, useKit, useWindowMetrics } from './kit'
import { MotionPress } from './phoneMotion'
import { providerChoices, providerGrid, type ProviderChoice } from './phoneProviderChoices'

export function ProviderSearch({ label, value, change }: {
  label: string
  value: string
  change: (value: string) => void
}) {
  const { c, t } = useKit()
  const [focused, focus] = useState(false)
  return (
    <View style={[s.search, { backgroundColor: c.surface, borderColor: focused ? c.accent : c.border }]}>
      <Search size={17} color={c.secondary} />
      <TextInput accessibilityLabel={label} value={value} onChangeText={change}
        placeholder={label} placeholderTextColor={c.secondary} autoCapitalize="none" autoCorrect={false}
        returnKeyType="search" disableFullscreenUI onFocus={() => focus(true)} onBlur={() => focus(false)}
        style={[s.field, { color: c.text }]} />
      {!!value && <IconButton label={t('清空搜索', 'Clear search')} compact icon={X} onPress={() => change('')} />}
    </View>
  )
}

export function ProviderPicker({ presets, login, configure, close }: {
  presets: PhoneView['presets']
  login?: () => void
  configure: (mode: string) => void
  close: () => void
}) {
  const { c, t } = useKit()
  const window = useWindowMetrics()
  const [query, search] = useState('')
  const [sort, order] = useState(false)
  const [width, measure] = useState(0)
  const done = useRef(false)
  const choices = providerChoices(presets, !!login, query, sort, t)
  const grid = providerGrid(width || window.width - 32, window.fontScale)
  function dismiss() {
    done.current = true
    Keyboard.dismiss()
    close()
  }
  function pick(choice: ProviderChoice) {
    if (done.current) return
    dismiss()
    return choice.kind === 'chatgpt' ? login?.() : configure(choice.id)
  }
  return (
    <Sheet title={t('添加分组', 'Add group')} close={dismiss} tall={presets.length > 8} pageKey={String(sort) + query}
      pinned={<View style={s.top}>
        <Text style={[s.caption, { color: c.secondary }]}>
          {t('从常用服务商一键添加，或自定义配置', 'Choose a provider or create a custom setup.')}
        </Text>
        <View style={s.toolbar}>
          <ProviderSearch label={t('搜索供应商', 'Search providers')} value={query} change={search} />
          <MotionPress accessibilityRole="button" accessibilityState={{ selected: sort }}
            accessibilityLabel={sort ? t('恢复默认顺序', 'Restore default order') : t('按名称排序', 'Sort by name')}
            style={({ pressed }) => [s.sort, { backgroundColor: sort || pressed ? c.soft : 'transparent' }]}
            onPress={() => order(!sort)}>
            <ArrowDownAZ color={sort ? c.accent : c.secondary} size={21} />
          </MotionPress>
        </View>
      </View>}>
      <View style={s.content}>
        <View style={[s.grid, { gap: grid.gap }]} onLayout={event => measure(event.nativeEvent.layout.width)}>
          {choices.map(choice => {
            const custom = choice.kind === 'custom'
            return (
              <MotionPress key={choice.kind + choice.id} accessibilityRole="button" accessibilityLabel={choice.name}
                onPress={() => pick(choice)} style={({ pressed }) => [s.tile, {
                  width: grid.tileWidth, backgroundColor: custom ? c.accentTop : c.hover, opacity: pressed ? .72 : 1,
                }]}>
                {custom ? <Plus size={19} color={c.onAccent} /> : choice.id === 'openrouter'
                  ? <Network size={19} color={c.text} /> : <ModelBrandIcon size={19}
                    model={choice.id === 'dashscope-intl' ? 'qwen' : choice.id} name={choice.name} />}
                <Text style={[s.name, { color: custom ? c.onAccent : c.text }]}>{choice.name}</Text>
              </MotionPress>
            )
          })}
        </View>
        {choices.length === 1 && !!query.trim() &&
          <Text accessibilityLiveRegion="polite" style={[s.caption, { color: c.secondary }]}>
            {t('没有匹配的供应商', 'No matching providers')}
          </Text>}
        <Text style={[s.caption, { color: c.secondary }]}>
          {t('自定义配置需手动填写服务地址和密钥。', 'For custom setup, enter the service URL and API key.')}
          {login && choices.some(choice => choice.kind === 'chatgpt') && t(
            'ChatGPT 登录使用套餐额度，生图和语音 API 需单独配置，可能另行计费。',
            ' ChatGPT sign-in uses your plan. Image and voice APIs are configured and billed separately.')}
        </Text>
      </View>
    </Sheet>
  )
}

const s = StyleSheet.create({
  search: {
    flex: 1, minWidth: 0, paddingLeft: 11, paddingRight: 3, gap: 7, borderRadius: corners.field,
    borderWidth: 1, flexDirection: 'row', alignItems: 'center',
  },
  field: { flex: 1, minWidth: 0, minHeight: 44, fontSize: 15, paddingVertical: 8 },
  top: { paddingHorizontal: 16, paddingVertical: 12, gap: 12 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sort: { height: 44, width: 44, borderRadius: corners.field, alignItems: 'center', justifyContent: 'center' },
  content: { paddingHorizontal: 16, gap: 13, paddingBottom: 4 },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  tile: {
    flexDirection: 'row', alignItems: 'center', minHeight: 51, paddingVertical: 12, paddingHorizontal: 11,
    gap: 8, borderRadius: corners.field,
  },
  name: { flexShrink: 1, fontWeight: '500', fontSize: 15, lineHeight: 20 },
  caption: { fontSize: 13, lineHeight: 19 },
})
