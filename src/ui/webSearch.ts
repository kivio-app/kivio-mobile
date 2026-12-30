import type { PhoneView } from '../../modules/kivio-agent'
import type { Translate } from './kit'

type View = Pick<PhoneView, 'profiles' | 'webServices' | 'prefs' | 'regionalSearch'>
const providers = {
  DEEPSEEK: ['DeepSeek', 'DeepSeek'],
  ZHIPU: ['智谱', 'Zhipu'],
  KIMI: ['Kimi', 'Kimi'],
  QWEN: ['阿里云百炼', 'DashScope'],
} as const

export function engineLabel(engine: string, t: Translate) {
  if (Object.hasOwn(providers, engine)) {
    const [zh, en] = providers[engine as keyof typeof providers]
    return t(zh, en)
  }
  if (engine === 'DDG') return 'DuckDuckGo'
  if (engine === 'BING') return t('必应国内版', 'Bing China')
  if (engine === 'PARALLEL') return 'Parallel'
  if (engine === 'EXA') return 'Exa'
  if (engine === 'HOMEBREW') return 'Homebrew'
  if (engine === 'X_POST') return t('X 原帖', 'X post')
  return ''
}

// The native host authorizes provider bindings. No endpoint or secret is
// passed to the preferences API, including when an account is replaced.
export function webSearchChoices(view: View, t: Translate) {
  const defaults = [
    { value: 'auto', title: t('自动', 'Automatic'), sub: t('Parallel 优先，按需换源', 'Parallel first, with fallbacks') },
    { value: 'cn', title: t('国内搜索', 'Mainland China'), sub: t('优先使用必应国内版', 'Bing China first') },
    { value: 'global', title: t('全球搜索', 'Global search'), sub: t('优先使用 Parallel', 'Parallel first') },
    { value: 'exa', title: t('Exa 优先', 'Exa first'), sub: t('按需改用 Parallel 或必应国内版', 'Fall back to Parallel or Bing China as needed') },
  ]
  const services = (view.webServices || []).flatMap(({ profile, engine }) => {
    const item = view.profiles.find((p) => p.id === profile)
    if (!item || item.endpoint === 'device' || !Object.hasOwn(providers, engine)) return []
    const title = engineLabel(engine, t)
    const sub = [item.name && item.name !== title && item.name, item.model].filter(Boolean).join(' · ')
    return [{ value: 'profile:' + profile, title, sub }]
  })
  const current = [...defaults, ...services].find((item) => item.value === view.prefs.webSearch) || defaults[0]
  return { defaults, services, current }
}

export function webSearchTitle(view: View, t: Translate) {
  const { current } = webSearchChoices(view, t)
  return current.value.startsWith('profile:') ? current.title : [current.title, current.sub].join(' · ')
}
