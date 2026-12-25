import type { ChatGPTAccount, ChatGPTOperation, PhoneView } from '../../modules/kivio-agent'
import type { Translate } from './kit'

const statuses = [
  'ok', 'cancelled', 'busy', 'network', 'timeout', 'auth', 'permission',
  'error', 'unconfirmed', 'limit', 'browser', 'stale', 'region',
] as const
export type ChatGPTStatus = typeof statuses[number]
export type ChatGPTModel = { slug: string; name: string }
// An operation can hit a limit on a different account from the active one.
// Deduplicate only the expanded row that already owns the notice.
export function chatGPTUsageNotice(active: string | undefined, showActiveLimit: boolean, feedbackId?: string) {
  const id = feedbackId ?? (showActiveLimit ? active : undefined)
  if (id === undefined) return
  return { id, active: !!id && id === active }
}
type Result = { status: ChatGPTStatus; id?: string; models?: ChatGPTModel[]; welcome?: boolean }

function validId(id: unknown): id is string {
  return typeof id === 'string' && !!id && !/[\s\p{Cc}\p{Cf}]/u.test(id)
}

// Only display catalog fields. Never copy provider errors or sign-in data to React state.
export function chatGPTResult(raw: string, op: ChatGPTOperation, account: string): Result {
  try {
    const reply = JSON.parse(raw)
    if (!statuses.includes(reply.status)) return { status: 'error' }
    if (reply.status !== 'ok') {
      // Authorization may have succeeded before loading the catalog failed.
      if (op === 'login' && validId(reply.id) && (!account || reply.id === account) &&
          ['network', 'limit', 'timeout', 'error', 'region'].includes(reply.status))
        return { status: reply.status, id: reply.id }
      return { status: reply.status === 'unconfirmed' && op !== 'logout' ? 'error' : reply.status }
    }
    if (op !== 'login' && op !== 'models') return { status: 'ok' }
    const id = reply.id === undefined && op === 'models' ? account : reply.id
    if (!validId(id) || (account && account !== id)) return { status: 'stale' }
    const models: ChatGPTModel[] = []
    const seen = new Set<string>()
    if (Array.isArray(reply.models)) for (const item of reply.models) {
      if (!validId(item?.slug) || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,159}$/.test(item.slug) || seen.has(item.slug)) continue
      const name = typeof item.name === 'string' ? item.name.trim() : ''
      models.push({ slug: item.slug, name: name && name.length <= 160 && !/[\p{Cc}\p{Cf}]/u.test(name) ? name : item.slug })
      seen.add(item.slug)
      if (models.length === 256) break
    }
    return { status: 'ok', id, models, welcome: reply.welcome === true }
  } catch {
    return { status: 'error' }
  }
}

export function chatGPTAccountName(account: ChatGPTAccount, accounts: ChatGPTAccount[], fallback: string) {
  const name = account.label.trim()
  const same = accounts.filter(a => a.label.trim() === name)
  return same.length < 2 ? name || fallback : (name || fallback) + ' · ' + (1 + same.findIndex(a => a.id === account.id))
}

export function chatGPTBlock(state: Pick<PhoneView, 'active' | 'queue' | 'device'>, attached: boolean, t: Translate) {
  if (state.active || state.device.background || state.queue?.length)
    return t('请先结束任务并处理排队消息。', 'Finish the task and clear queued messages first.')
  if (attached) return t('请先移除当前附件，再切换模型。', 'Remove the attachment before switching models.')
}

export function chatGPTMessage(status: ChatGPTStatus, t: Translate) {
  switch (status) {
    case 'ok': return ''
    case 'cancelled': return t('已取消登录。', 'Sign-in cancelled.')
    case 'busy': return t('请等待当前操作完成。', 'Wait for the current action to finish.')
    case 'network': return t('连接 ChatGPT 失败，请检查网络后重试。', 'Check the connection to ChatGPT and try again.')
    case 'region': return t('OpenAI 提示当前国家或地区暂不受支持。', 'OpenAI reports that the current country or region is unsupported.')
    case 'timeout': return t('请求超时，请重试。', 'Request timed out. Try again.')
    case 'auth': return t('请重新登录 ChatGPT。', 'Sign in to ChatGPT again.')
    case 'permission': return t('请重新登录并授权使用 ChatGPT 套餐。', 'Sign in again and grant access to your ChatGPT plan.')
    case 'unconfirmed': return t('本机已断开，远端撤销未确认。请在 ChatGPT 设置中核对。',
      'Disconnected on this device. Check ChatGPT settings to confirm access was revoked.')
    case 'limit': return t('ChatGPT 用量已达上限', 'ChatGPT usage limit reached')
    case 'browser': return t('无法打开浏览器，请检查默认浏览器设置。', 'Check your default browser settings and try again.')
    case 'stale': return t('账号或模型已变化，请重新选择。', 'The account or model changed. Select again.')
    default: return t('操作未完成，请重试。', 'Could not complete the action. Try again.')
  }
}
