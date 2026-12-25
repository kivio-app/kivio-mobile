import { corners } from './corners'
import { useMemo, useState, type ReactNode } from 'react'
import { FlatList, Keyboard, ScrollView, Text, TextInput, View } from 'react-native'
import { AppWindow, Cloud, Cpu, Layers, Plus, Search } from 'lucide-react-native'
import type { PhoneView } from '../../modules/kivio-agent'
import type { ModelSource } from './modelRoles'
import { Button, Field, useKit, useWindowMetrics } from './kit'
import { Group, Item, PlainList, settingsColumn, row, useColors } from './phoneKit'
import { useChatGPTAccounts, type ChatGPTAccountProps } from './phoneChatGPT'
import { ProviderPicker, ProviderSearch } from './phoneProviderPicker'

type Launchable = { id: string; name: string }
export function AppPicker({ apps, choose }: { apps: Launchable[]; choose: (id: string) => void }) {
  const { t, c } = useKit()
  const [query, search] = useState('')
  const entries = useMemo(() => {
    const names = new Map<string, number>()
    for (const app of apps) names.set(app.name, (names.get(app.name) ?? 0) + 1)
    return apps.map((app) => ({
      ...app,
      duplicate: (names.get(app.name) ?? 0) > 1,
      match: (app.name + ' ' + app.id).toLowerCase(),
    }))
  }, [apps])
  const term = query.trim().toLowerCase()
  const matches = useMemo(
    () => (term ? entries.filter((row) => row.match.includes(term)) : entries),
    [entries, term],
  )
  return (
    <View style={{ flex: 1, paddingHorizontal: 16, paddingTop: 8, gap: 10 }}>
      <Field
        placeholder={t('搜索应用或包名', 'Find an app or package')}
        value={query}
        onChangeText={search}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
      />
      <PlainList>
        <FlatList
          data={matches}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          initialNumToRender={14}
          windowSize={6}
          contentContainerStyle={{ paddingBottom: 18 }}
          keyExtractor={(app) => app.id}
          ListEmptyComponent={
            <Text style={{ paddingVertical: 24, color: c.secondary, textAlign: 'center' }}>
              {t('未找到应用', 'No matching apps')}
            </Text>
          }
          renderItem={({ item }) => (
            <Item
              icon={AppWindow}
              title={item.name}
              sub={item.duplicate || (term && !item.name.toLowerCase().includes(term)) ? item.id : undefined}
              onPress={() => choose(item.id)}
            />
          )}
        />
      </PlainList>
    </View>
  )
}

export function Providers({
  configure,
  offline,
  progress,
  choose,
  ...props
}: ChatGPTAccountProps & {
  configure: (mode: string) => void
  offline: () => void
  progress: string
  choose: (id: string) => void
}) {
  const { t } = useKit()
  const { state, busy } = props
  const [adding, open] = useState(false)
  const [term, search] = useState('')
  const chat = useChatGPTAccounts(props, term.trim().toLowerCase())
  const device = state.profiles.find((p) => p.endpoint === 'device')
  return (<>
    <ModelGroups
      mobile={{ term, search, chat, busy }}
      sources={state.services ?? []}
      create={() => { Keyboard.dismiss(); open(true) }}
      edit={(id) => configure('models/' + id)}
      device={
        device && (
          <Group title={t('本地模型', 'Local models')}>
            <Item
              icon={Cpu}
              title={device.model}
              disabled={!!progress}
              sub={
                progress ||
                (state.modelInstalled
                  ? t('在手机上离线运行', 'Runs offline')
                  : t('按需下载 · 491 MB', 'On demand · 491 MB'))
              }
              value={
                state.modelInstalled
                  ? device.id === state.profile
                    ? t('使用中', 'Active')
                    : t('使用', 'Use')
                  : progress
                    ? t('下载中', 'Downloading')
                    : t('下载', 'Download')
              }
              onPress={() => (state.modelInstalled ? choose(device.id) : offline())}
            />
          </Group>
        )
      }
    />
    {adding && <ProviderPicker presets={state.presets} close={() => open(false)}
      configure={mode => { search(''); configure(mode) }}
      login={chat ? () => { search(''); return chat.add() } : undefined} />}
  </>)
}

type GroupListProps = {
  mobile?: { term: string; search: (value: string) => void; chat: ReturnType<typeof useChatGPTAccounts>; busy: boolean }
  sources: ModelSource[]
  create: () => void
  edit: (id: string) => void
  device?: ReactNode
}

export function ModelGroups(props: GroupListProps) {
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      contentContainerStyle={{ ...settingsColumn, paddingBottom: 32 }}
    >
      <ModelGroupRows {...props} />
    </ScrollView>
  )
}

export function ModelGroupRows({ sources, create, edit, device, mobile }: GroupListProps) {
  const { t } = useKit()
  const c = useColors()
  const { width, fontScale } = useWindowMetrics()
  const [localTerm, search] = useState('')
  const term = mobile?.term ?? localTerm
  const match = term.trim().toLowerCase()
  const saved = sources.filter((p) =>
    [p.name, p.endpoint, ...p.models].some((v) => v?.toLowerCase().includes(match)),
  )
  const count = saved.length + (mobile?.chat?.count ?? 0)
  const stack = width < 370 || fontScale > 1.2
  return (
    <>
      {mobile ? (
        <View style={{ flexDirection: stack ? 'column' : 'row', gap: 9, marginVertical: 10, alignItems: 'center' }}>
          <View style={stack ? { width: '100%', flexDirection: 'row' } : { flex: 1, flexDirection: 'row' }}>
            <ProviderSearch label={t('搜索分组或模型', 'Search groups or models')} value={term} change={mobile.search} />
          </View>
          <View style={stack ? { width: '100%' } : undefined}>
            <Button label={t('添加分组', 'Add group')} icon={Plus} disabled={mobile.busy} onPress={create} />
          </View>
        </View>
      ) : sources.length > 3 && (
        <View
          style={[
            row,
            { backgroundColor: c.surface, borderRadius: corners.field, paddingHorizontal: 16, gap: 9, marginVertical: 10 },
          ]}
        >
          <Search color={c.sub} size={18} />
          <TextInput
            disableFullscreenUI
            accessibilityLabel={t('搜索分组或模型', 'Find a group or model')}
            value={term}
            placeholder={t('搜索分组或模型', 'Find a group or model')}
            autoCapitalize="none"
            autoCorrect={false}
            placeholderTextColor={c.sub}
            onChangeText={search}
            style={{ flex: 1, color: c.text, fontSize: 15, minHeight: 46 }}
          />
        </View>
      )}
      <Group title={mobile ? t('已添加', 'Added') + ' · ' + count : t('模型分组', 'Model groups')}>
          {mobile?.chat?.rows}
          {saved.map((p) => {
            const host = p.endpoint.replace(/^https?:\/\//i, '').split('/')[0]
            const matched = p.models.find((m) => m.toLowerCase().includes(match))
            const n = p.models.length
            return (
              <Item
                key={p.id}
                title={p.name || host}
                icon={Layers}
                sub={match && matched ? matched : host !== p.name ? host : undefined}
                value={
                  n ? t(`${n} 个模型`, `${n} ${n === 1 ? 'model' : 'models'}`) : t('添加模型', 'Add models')
                }
                onPress={() => edit(p.id)}
              />
            )
          })}
          {!count && !!match && <Item title={t('没有匹配的分组', 'No matching groups')} />}
          {!count && !match && mobile && !mobile.chat?.pending &&
            <Item title={t('还没有添加分组', 'No groups yet')} sub={t('点「添加分组」选择服务商。', 'Use Add group to choose a provider.')} />}
          {!mobile && <Item title={t('新建分组', 'New group')} icon={Plus} color={c.blue} onPress={create} />}
      </Group>
      {!match && device}
    </>
  )
}

export function ProviderTemplates({
  presets,
  configure,
}: {
  presets: PhoneView['presets']
  configure: (key: string) => void
}) {
  const { t } = useKit()
  return (
    <>
      <Group>
        <Item
          icon={Plus}
          title={t('自定义服务', 'Custom provider')}
          sub={t('兼容 OpenAI 格式', 'OpenAI compatible')}
          onPress={() => configure('custom')}
        />
      </Group>
      <Group title={t('选择供应商', 'Choose a provider')}>
        {presets.map((p) => (
          <Item
            key={p.id}
            title={p.id === 'qwen' ? t(p.name, 'Alibaba Cloud · Qwen') : p.name}
            sub={p.url.split('/')[2]}
            icon={Cloud}
            onPress={() => configure(p.id)}
          />
        ))}
      </Group>
    </>
  )
}
