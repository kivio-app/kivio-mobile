import type { PhoneView } from '../../modules/kivio-agent'
import type { Translate } from './kit'

export type ProviderChoice = { kind: 'custom' | 'chatgpt' | 'preset'; id: string; name: string }

// Search aliases never create providers. International templates share the
// local provider's aliases but retain their own endpoint and editor ID.
const aliases: Record<string, string> = {
  deepseek: '深度求索',
  qwen: 'Alibaba Cloud 通义千问 阿里云百炼',
  dashscope: 'Alibaba Cloud Qwen 通义千问 阿里云百炼',
  moonshot: '月之暗面 Kimi',
  'kimi-coding': '月之暗面 Moonshot 编程',
  glm: '智谱 清言',
  'glm-coding': '智谱 编程',
  minimax: '稀宇科技 海螺',
  doubao: '豆包 字节跳动 火山方舟',
  mimo: '小米',
  'mimo-plan': '小米 MiMo',
  longcat: '美团',
  tokenhub: '腾讯',
  siliconflow: '硅基流动',
  stepfun: '阶跃星辰',
}

export function providerChoices(presets: PhoneView['presets'], chatgpt: boolean, term: string, byName: boolean, t: Translate) {
  const query = term.trim().toLowerCase()
  const matches = (...values: string[]) => !query || values.some(value => value.toLowerCase().includes(query))
  const choices: ProviderChoice[] = []
  if (chatgpt && matches('ChatGPT 登录', 'Sign in with ChatGPT', 'OpenAI', '订阅', '套餐', 'plan'))
    choices.push({ kind: 'chatgpt', id: 'chatgpt', name: t('ChatGPT 登录', 'Sign in with ChatGPT') })
  // An entry is configurable only if it came from this build's native editor.
  for (const preset of presets) {
    const name = preset.id === 'qwen' ? t('通义千问', 'Qwen') : preset.name
    const alias = aliases[preset.id.replace(/-intl$/, '')] || ''
    if (matches(preset.id, name, preset.name, preset.url, alias, preset.id.endsWith('-intl') ? '国际版' : ''))
      choices.push({ kind: 'preset', id: preset.id, name })
  }
  if (byName) choices.sort((a, b) => a.name.localeCompare(b.name))
  choices.unshift({ kind: 'custom', id: 'custom', name: t('自定义配置', 'Custom setup') })
  return choices
}

export function providerGrid(width: number, fontScale: number) {
  const gap = 9
  const minimum = 50 + 92 * Math.max(1, fontScale)
  const columns = Math.max(1, Math.min(3, Math.floor((width + gap) / (minimum + gap))))
  return { gap, columns, tileWidth: Math.floor((width - (columns - 1) * gap) / columns) }
}
