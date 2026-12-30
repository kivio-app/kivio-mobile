import { useState } from 'react'
import { Text } from 'react-native'
import { Check, Globe, SlidersHorizontal } from 'lucide-react-native'
import type { PhoneView } from '../../modules/kivio-agent'
import { useKit } from './kit'
import { Group, Item, useColors } from './phoneKit'
import { webSearchChoices } from './webSearch'

export function WebSearchChoices({ view, choose, manage }: {
  view: PhoneView
  choose: (value: string) => void
  manage: () => void
}) {
  const { t } = useKit()
  const colors = useColors()
  const [confirm, setConfirm] = useState('')
  const { defaults, services, current } = webSearchChoices(view, t)
  const pending = services.find((item) => item.value === confirm)
  const hint = { color: colors.sub, fontSize: 13, lineHeight: 20, padding: 12 }
  if (pending) return (
    <Group title={pending.title + ' · ' + pending.sub}>
      <Text style={hint}>{t(
        '你明确要求查网页时，Kivio 可使用这个账户的密钥向同一服务发送可公开的检索词。搜索请求不含聊天原文或设备内容。每项任务最多调用一次，服务商可能收取搜索或模型费用。无可用结果时会尝试免密搜索。定时任务不使用付费检索。',
        'When you ask to search the web, Kivio may use this account to send public search terms to the same provider once per task. Search requests exclude chat messages and content from your device. Search or model fees may apply. Keyless search is the fallback. Scheduled tasks use keyless search only.',
      )}</Text>
      <Item icon={Check} title={t('启用此服务', 'Enable this service')} onPress={() => choose(pending.value)} />
      <Item title={t('返回', 'Back')} onPress={() => setConfirm('')} />
    </Group>
  )
  return (
    <>
      <Group title={t('免密搜索', 'No API key required')}>
        {defaults.map(({ value, title, sub }) =>
          <Item key={value} title={title} sub={sub} selected={value === current.value} onPress={() => choose(value)} />,
        )}
        <Text style={hint}>{t(
          '结果不足或读不到原文时，Kivio 可在 Parallel、Exa 和必应国内版之间换源补查。任务记录会显示实际使用的服务和来源。',
          'If results are incomplete or a page cannot be read, Kivio can switch between Parallel, Exa and Bing China. Task activity shows the services and sources used.',
        )}</Text>
        <Text style={hint}>{t(
          '搜索时，Kivio 只发送可公开的检索词和查证目标，不发送聊天原文或设备内容。提取正文时，Kivio 只向 Parallel 或 Exa 发送该服务自己搜到的链接。返回的正文可能来自缓存。',
          'Kivio sends search providers only public search terms and the facts to verify. Search requests exclude chat messages and content from your device. For page extraction, Parallel and Exa each receive only links from their own results. Page text may be cached.',
        )}</Text>
        <Text style={hint}>{t(
          '若网络只返回虚拟地址，Kivio 可用阿里公共 DNS 或 Google 公共 DNS 核对公开网页的域名。这里只发送域名。',
          'If the network returns only synthetic addresses, Kivio may check the public hostname with Alibaba or Google Public DNS. Only the hostname is sent.',
        )}</Text>
      </Group>
      <Group title={t('模型服务检索 · 可能收费', 'Provider search · Fees may apply')}>
        {services.map(({ value, title, sub }) =>
          <Item key={value} icon={Globe} title={title} sub={sub} selected={value === current.value}
            onPress={() => setConfirm(value)} />,
        )}
        {!services.length && <Text style={hint}>{t(
          '支持 DeepSeek、智谱、Kimi 和阿里云百炼的部分官方接口。其他模型和中转服务也可以使用上方的免密搜索。',
          'Supported official endpoints include DeepSeek, Zhipu, Kimi and DashScope. Other models and relays can use the keyless options above.',
        )}</Text>}
        <Item icon={SlidersHorizontal} title={t('模型管理', 'Model manager')} onPress={manage} />
      </Group>
    </>
  )
}
