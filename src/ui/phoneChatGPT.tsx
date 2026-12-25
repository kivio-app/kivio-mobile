import React, { useLayoutEffect, useRef, useState } from 'react'
import { ActivityIndicator, AppState, Linking, StyleSheet, Text, View } from 'react-native'
import { ChevronDown, ExternalLink, Layers } from 'lucide-react-native'
import { phone, type ChatGPTOperation, type PhoneView } from '../../modules/kivio-agent'
import { Button, useKit } from './kit'
import { Item } from './phoneKit'
import { ModelBrandIcon } from './brandIcons'
import { MotionPress } from './phoneMotion'
import { usePrompt } from './prompts'
import {
  chatGPTAccountName, chatGPTBlock, chatGPTMessage, chatGPTResult, chatGPTUsageNotice,
  type ChatGPTModel, type ChatGPTStatus,
} from './phoneChatGPTState'

export function hasChatGPT(state: PhoneView) {
  return !!state.chatgpt && typeof phone?.chatgpt === 'function' && typeof phone.cancelChatgpt === 'function'
}

async function request(op: ChatGPTOperation, id: string, model?: string) {
  try {
    if (phone?.chatgpt) return chatGPTResult(await phone.chatgpt(op, JSON.stringify({ id, model })), op, id)
  } catch {}
  return { status: 'error' as const }
}

export function ChatGPTUsage({ id, limited, active }: { id: string; limited?: boolean; active: boolean }) {
  const { c, t, notice } = useKit()
  const opening = useRef(false)
  async function open() {
    if (opening.current) return
    opening.current = true
    const result = await request('usage', id)
    opening.current = false
    if (result.status !== 'ok') notice(chatGPTMessage(result.status, t))
  }
  const label = t('管理用量', 'Manage usage')
  const title = limited ? chatGPTMessage('limit', t)
    : active ? t('正在使用 ChatGPT 套餐', 'Using ChatGPT plan') : t('ChatGPT 套餐用量', 'ChatGPT plan usage')
  return (
    <MotionPress accessibilityRole="link" accessibilityLabel={title + ' · ' + label}
      accessibilityLiveRegion={limited ? 'polite' : 'none'} onPress={open} style={s.usage}>
      <Text style={[s.caption, { flex: 1, color: limited ? c.warning : c.secondary }]}>{title}</Text>
      <Text style={[s.caption, { fontWeight: '600', color: c.accent }]}>{label}</Text>
      <ExternalLink size={14} color={c.accent} />
    </MotionPress>
  )
}

export type ChatGPTAccountProps = {
  state: PhoneView
  busy: boolean
  attached: boolean
  act: (work: () => Promise<void>) => Promise<void>
  refresh: () => Promise<void>
  forget: () => void
}
type Catalog = { id: string; models?: ChatGPTModel[] }

export function useChatGPTAccounts({ state, busy, attached, act, refresh, forget }: ChatGPTAccountProps, query: string) {
  const { t, c, notice } = useKit()
  const ask = usePrompt()
  const [catalog, show] = useState<Catalog>()
  const [pending, wait] = useState<ChatGPTOperation>()
  const [cancelling, stopping] = useState(false)
  const [returned, setReturned] = useState(false)
  const [feedback, report] = useState<{ status: ChatGPTStatus; id: string }>()
  const mounted = useRef(false)
  const login = useRef<'waiting' | 'cancelling' | undefined>(undefined)
  const block = chatGPTBlock(state, attached, t)
  const plan = state.chatgpt
  const latest = useRef({ plan, catalog, block, busy })
  latest.current = { plan, catalog, block, busy }

  // Browser focus changes do not end a sign-in. Leaving this screen does.
  useLayoutEffect(() => {
    mounted.current = true
    // A browser can show an error without ever redirecting to the app.
    // Foregrounding alone is neither a failed sign-in nor a successful one.
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active' && login.current === 'waiting') setReturned(true)
    })
    return () => {
      listener.remove()
      mounted.current = false
      if (login.current === 'waiting') void phone?.cancelChatgpt?.().catch(() => {})
    }
  }, [])

  if (!plan || !hasChatGPT(state)) return null
  const { active, accounts } = plan
  const visible = accounts.filter(account => !query ||
    ('ChatGPT OpenAI 套餐 ' + account.label).toLowerCase().includes(query) ||
    state.profiles.some(p => p.chatgptAccount === account.id && p.model.toLowerCase().includes(query)))
  const disabled = busy || !!pending
  const selected = accounts.find(a => a.id === catalog?.id && a.connected)
  const current = state.profiles.find(p => p.id === state.profile && p.chatgptAccount === active)
  const limit = feedback?.status === 'limit'
  const usage = chatGPTUsageNotice(active, !!plan.limited && visible.some(a => a.id === active),
    limit ? feedback.id : undefined)

  async function cancel() {
    if (login.current !== 'waiting') return
    login.current = 'cancelling'
    stopping(true)
    try {
      await phone?.cancelChatgpt?.()
    } catch {
      if (!mounted.current || !login.current) return
      login.current = 'waiting'
      stopping(false)
      notice(t('未能取消登录，请重试。', 'Could not cancel sign-in. Try again.'))
    }
  }

  function run(op: Exclude<ChatGPTOperation, 'usage'>, id = '', model?: string) {
    const now = latest.current
    if (!mounted.current || !now.plan || now.busy || login.current) return
    const account = now.plan.accounts.find(a => a.id === id)
    if (op === 'login' ? id && !account : !account?.connected) return
    // Refreshing the active catalog can remove a model that is no longer
    // available and move the conversation back to the device.
    const activeAccount = !!id && id === now.plan.active
    const changesChat = op === 'select' || (op === 'logout' && activeAccount)
    if ((changesChat || activeAccount) && now.block) return notice(now.block)
    if (op === 'select' && (id !== now.catalog?.id || !now.catalog.models?.some(m => m.slug === model))) return
    return act(async () => {
      if (op === 'login') {
        setReturned(false)
        login.current = 'waiting'
      }
      if (op === 'login' || op === 'models') show(id ? { id } : undefined)
      wait(op)
      report(undefined)
      const result = await request(op, id, model)
      login.current = undefined
      if (changesChat && (result.status === 'ok' || result.status === 'unconfirmed')) forget()
      // A failed login can still have saved a pending registration. Always reread it.
      let refreshed = true
      try { await refresh() } catch { refreshed = false }
      if (!mounted.current) return
      wait(undefined)
      stopping(false)
      if (!refreshed) {
        show(undefined)
        notice(t('请重新打开模型管理，核对账号状态。', 'Reopen the model manager to check your accounts.'))
      }
      if (result.status !== 'ok') {
        report({ status: result.status, id: result.id || id })
        if (refreshed && result.id) show({ id: result.id })
        else if (op === 'logout' || result.status === 'stale' || result.status === 'auth') show(undefined)
        return
      }
      if (op === 'logout') show(undefined)
      if (op === 'select') notice(t('已切换对话模型', 'Chat model changed'))
      if (refreshed && result.id && result.models) show({ id: result.id, models: result.models })
      if (result.welcome) ask(t('已授权使用 ChatGPT 套餐', 'Your ChatGPT plan is connected'),
        t('选择此账号的模型后，符合条件的请求会使用你的 ChatGPT 套餐。可在 ChatGPT 设置中管理用量。',
          'When you select a model from this account, eligible requests use your ChatGPT plan. Manage usage in ChatGPT settings.'),
        [{ text: t('知道了', 'Got it') }])
    })
  }

  function disconnect(id: string, label: string) {
    const wasActive = id === active
    ask(t('断开 ChatGPT 账号？', 'Disconnect ChatGPT account?'), label + '\n' + (wasActive
      ? t('当前对话将切回本机模式。', 'Chat will switch to on-device mode.')
      : t('断开后需要重新登录才能使用此账号。', 'Sign in again to use this account.')), [
      { text: t('取消', 'Cancel'), style: 'cancel' },
      { text: t('断开', 'Disconnect'), style: 'destructive', onPress: () => {
        if (wasActive !== (id === latest.current.plan?.active)) return notice(chatGPTMessage('stale', t))
        return run('logout', id)
      } },
    ])
  }

  const rows = (
    <>
      {(pending === 'login' || (feedback && !limit)) && <View style={s.content}>
        {pending === 'login' && <>
          <Text accessibilityLiveRegion="polite" style={[s.caption, { color: c.text }]}>
            {returned
              ? t('尚未收到授权。如果浏览器提示地区不受支持，可以取消登录并核对支持范围。',
                'Still waiting for authorization. If the browser reported an unsupported region, cancel sign-in and check availability.')
              : t('正在等待浏览器授权，完成后请返回 Kivio。', 'Finish signing in through your browser, then return to Kivio.')}
          </Text>
          <Button variant="secondary" label={t('取消登录', 'Cancel sign-in')} busy={cancelling} onPress={cancel} />
        </>}
        {feedback && !limit && <Text accessibilityLiveRegion="polite"
          style={[s.caption, { color: feedback.status === 'cancelled' ? c.secondary : c.warning }]}>
          {chatGPTMessage(feedback.status, t)}
        </Text>}
        {((pending === 'login' && returned) || feedback?.status === 'region') &&
          <MotionPress accessibilityRole="link" style={[s.usage, { paddingHorizontal: 0 }]}
            onPress={() => void Linking.openURL('https://help.openai.com/en/articles/7947663-chatgpt-and-openai-api-supported-countries-and-territories')
              .catch(() => notice(chatGPTMessage('browser', t)))}>
            <Text style={[s.caption, { color: c.accent }]}>{t('查看 OpenAI 支持的国家和地区', 'View countries and regions supported by OpenAI')}</Text>
            <ExternalLink size={14} color={c.accent} />
          </MotionPress>}
      </View>}
      {usage && <ChatGPTUsage {...usage} limited />}
      {visible.map(account => {
        const { id, connected } = account
        const name = chatGPTAccountName(account, accounts, t('ChatGPT 账号', 'ChatGPT account'))
        const expanded = selected?.id === id
        const using = active === id && connected
        return (
          <React.Fragment key={id}>
            <Item leading={<ModelBrandIcon brand="openai" size={19} />} title={name} disabled={disabled}
              sub={['ChatGPT', using ? t('使用中', 'Active') : connected ? t('已连接', 'Connected') : t('待登录', 'Sign-in required'),
                using ? current?.model : undefined].filter(Boolean).join(' · ')}
              value={!connected ? t('重新登录', 'Sign in again') : expanded ? undefined : t('选择模型', 'Choose model')}
              right={expanded ? <ChevronDown size={16} color={c.secondary} /> : undefined}
              onPress={() => !connected ? run('login', id) : expanded ? show(undefined) : run('models', id)} />
            {expanded && <>
              {usage?.id !== id && <ChatGPTUsage id={id} active={using} limited={using && plan.limited} />}
              <View style={s.actions}>
                <Button variant="plain" label={t('刷新模型', 'Refresh models')} disabled={disabled} onPress={() => run('models', id)} />
                <Button variant="plain" label={t('重新登录', 'Sign in again')} disabled={disabled} onPress={() => run('login', id)} />
                <Button variant="plain" label={t('断开', 'Disconnect')} disabled={disabled || (using && !!block)} onPress={() => disconnect(id, name)} />
              </View>
              {!!block && <Text style={[s.content, s.caption, { color: c.secondary }]}>{block}</Text>}
              {pending === 'models' && <ActivityIndicator color={c.accent} style={s.content} />}
              {catalog?.models?.length === 0 && <Item title={t('此账号暂无可用模型', 'No models available for this account')} />}
              {catalog?.models?.map(({ slug, name }) => {
                const chosen = using && slug === current?.model
                return <Item key={slug} icon={Layers} title={name} sub={slug !== name ? slug : undefined}
                  selected={chosen} value={chosen ? undefined : t('使用', 'Use')} disabled={disabled || !!block}
                  onPress={chosen ? undefined : () => run('select', id, slug)} />
              })}
            </>}
          </React.Fragment>
        )
      })}
    </>
  )
  return { add: () => run('login'), count: visible.length, rows, pending: !!pending || !!feedback }
}

const s = StyleSheet.create({
  content: { paddingHorizontal: 15, paddingVertical: 11, gap: 10 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 4 },
  usage: { flexDirection: 'row', alignItems: 'center', minHeight: 40, gap: 6, paddingHorizontal: 15, paddingVertical: 5 },
  caption: { fontSize: 13, lineHeight: 18 },
})
