export type AgentBrand =
  | 'kivio-agent'
  | 'kivio-chat'
  | 'antigravity'
  | 'hermes'
  | 'claude'
  | 'codex'
  | 'gemini'
  | 'opencode'
  | 'kimi'
  | 'grok'
  | 'pi'
  | 'dsh'
  | 'generic'

export type ModelBrand =
  | 'openai'
  | 'claude'
  | 'gemini'
  | 'deepseek'
  | 'qwen'
  | 'zhipu'
  | 'hunyuan'
  | 'kimi'
  | 'grok'
  | 'minimax'
  | 'mistral'
  | 'meta'
  | 'doubao'
  | 'generic'

export type ModelLike = {
  id: string
  name: string
  providerId?: string
  providerName?: string
}

export type TranslateFn = (zh: string, en: string) => string

export function detectAgentBrand(id?: string, name?: string): AgentBrand {
  const key = (id || '').trim().toLowerCase()
  const label = (name || '').trim().toLowerCase()
  if (key === 'builtin' || label === 'kivio agent') return 'kivio-agent'
  if (key === 'chat' || label === 'kivio chat') return 'kivio-chat'
  if (key === 'antigravity' || key.includes('antigravity') || label.includes('antigravity')) return 'antigravity'
  if (key.includes('hermes') || label.includes('hermes')) return 'hermes'
  if (key === 'claude' || key.includes('claude') || label.includes('claude')) return 'claude'
  if (key === 'codex' || key.includes('codex') || label.includes('codex')) return 'codex'
  if (key === 'gemini' || key.includes('gemini') || label.includes('gemini')) return 'gemini'
  if (key === 'opencode' || key.includes('opencode') || label.includes('opencode')) return 'opencode'
  if (key === 'kimi' || key.includes('kimi') || label.includes('kimi')) return 'kimi'
  if (key === 'grok' || key.includes('grok') || label.includes('grok')) return 'grok'
  if (key === 'pi' || label === 'pi') return 'pi'
  if (/(?:^|[^a-z0-9])(?:dsh|deepseek[ _-]+harness)(?![a-z0-9])/.test(key + ' ' + label)) return 'dsh'
  return 'generic'
}

const MODEL_BRAND_RULES: readonly [RegExp, ModelBrand][] = [
  [/gpt|chatgpt|openai|codex|dall[-·]?e|(?:^|[-/])o[134](?:-|$)/, 'openai'],
  [/claude|anthropic|^(?:opus|sonnet|haiku)(?:[-[]|$)/, 'claude'],
  [/gemini|gemma|palm|bison/, 'gemini'],
  [/deepseek/, 'deepseek'],
  [/qwen|qwq|qvq|tongyi|wanx/, 'qwen'],
  [/glm|chatglm|zhipu|ox-alpha/, 'zhipu'],
  [/(?:^|[-/])hy[0-9]|(?:^|[-/])hy-|(?:^|[-/])hunyuan|混元/, 'hunyuan'],
  [/kimi|moonshot|^(?:k[23])(?:-|$)/, 'kimi'],
  [/grok/, 'grok'],
  [/minimax|abab/, 'minimax'],
  [/mistral|mixtral|codestral|pixtral|ministral|magistral|devstral/, 'mistral'],
  [/llama|llava|muse-spark/, 'meta'],
  [/doubao|seedream|(?:^|[-/])seed-[12]/, 'doubao'],
]

export function detectModelBrand(modelId?: string, modelName?: string): ModelBrand {
  const probe = `${modelId || ''} ${modelName || ''}`.trim().toLowerCase()
  if (!probe) return 'generic'
  for (const [re, brand] of MODEL_BRAND_RULES) {
    if (re.test(probe)) return brand
  }
  return 'generic'
}

export function modelBrandLabel(brand: ModelBrand, t: TranslateFn): string {
  switch (brand) {
    case 'openai':
      return 'OpenAI'
    case 'claude':
      return 'Claude'
    case 'gemini':
      return 'Gemini'
    case 'deepseek':
      return 'DeepSeek'
    case 'qwen':
      return t('通义千问', 'Qwen')
    case 'zhipu':
      return t('智谱 GLM', 'Zhipu GLM')
    case 'hunyuan':
      return t('腾讯混元', 'Hunyuan')
    case 'kimi':
      return 'Kimi'
    case 'grok':
      return 'Grok'
    case 'minimax':
      return 'MiniMax'
    case 'mistral':
      return 'Mistral'
    case 'meta':
      return 'Meta Llama'
    case 'doubao':
      return t('豆包', 'Doubao')
    case 'generic':
      return ''
  }
}

export type ModelTag = {
  label: string
  tone: 'success' | 'sky' | 'indigo'
}

export function modelTags(modelId: string, t: TranslateFn): ModelTag[] {
  const s = modelId.toLowerCase()
  const tags: ModelTag[] = []
  if (/(?:^|[-_/])free(?:$|[-_/])/.test(s)) {
    tags.push({ label: t('免费', 'Free'), tone: 'success' })
  }
  if (/(?:^|[-_/])(?:flashx?|mini|haiku|fast|lite|nano)(?:$|[-_/0-9])/.test(s)) {
    tags.push({ label: t('高速', 'Fast'), tone: 'sky' })
  }
  if (/(?:^|[-_/])(?:reasoner|thinking|r1|o1|o3|o4|qwq)(?:$|[-_/])/.test(s)) {
    tags.push({ label: t('推理', 'Reasoning'), tone: 'indigo' })
  }
  return tags.slice(0, 2)
}

const KNOWN_PROVIDER_NAMES: readonly [RegExp, [string, string], ModelBrand][] = [
  [/openai/, ['OpenAI', 'OpenAI'], 'openai'],
  [/anthropic|claude/, ['Anthropic', 'Anthropic'], 'claude'],
  [/google|gemini|aistudio/, ['Google AI', 'Google AI'], 'gemini'],
  [/deepseek/, ['DeepSeek', 'DeepSeek'], 'deepseek'],
  [/zhipu|bigmodel|glm/, ['智谱 AI', 'Zhipu AI'], 'zhipu'],
  [/bailian|dashscope|aliyun|qwen/, ['阿里百炼', 'Alibaba Bailian'], 'qwen'],
  [/hunyuan|tencent|tokenhub/, ['腾讯云 · 混元', 'Tencent Hunyuan'], 'hunyuan'],
  [/kimi|moonshot/, ['月之暗面 · Kimi', 'Moonshot Kimi'], 'kimi'],
  [/minimax/, ['MiniMax', 'MiniMax'], 'minimax'],
  [/volcengine|volces|doubao/, ['火山引擎', 'Volcengine'], 'doubao'],
  [/xai|grok/, ['xAI', 'xAI'], 'grok'],
  [/mistral/, ['Mistral', 'Mistral'], 'mistral'],
  [/openrouter/, ['OpenRouter', 'OpenRouter'], 'generic'],
  [/siliconflow|siliconcloud/, ['硅基流动', 'SiliconCloud'], 'generic'],
  [/ollama/, ['Ollama 本地', 'Ollama'], 'generic'],
  [/groq/, ['Groq', 'Groq'], 'generic'],
]

export function isOpaqueProviderId(providerId?: string): boolean {
  if (!providerId) return false
  const clean = providerId.trim()
  return /^provider[-_]?\d{6,}$/i.test(clean) || /^[0-9a-f]{8}-[0-9a-f-]{12,}$/i.test(clean)
}

export type ProviderModelGroup<T extends ModelLike = ModelLike> = {
  key: string
  label: string
  brand: ModelBrand
  models: T[]
}

export function isCatalogModel(a: ModelLike, b?: ModelLike) {
  return !!b && a.id === b.id && (a.providerId ?? '') === (b.providerId ?? '')
}

export function groupModelsByProvider<T extends ModelLike>(
  models: readonly T[],
  t: TranslateFn,
  agentName?: string,
  current?: T,
): ProviderModelGroup<T>[] {
  const buckets = new Map<string, T[]>()
  for (const m of models) {
    const key = (m.providerId || '').trim() || '__default__'
    const list = buckets.get(key)
    if (list) list.push(m)
    else buckets.set(key, [m])
  }

  let opaqueIndex = 0
  const groups: ProviderModelGroup<T>[] = []
  for (const [key, list] of buckets.entries()) {
    const first = list[0]!
    const explicitName = first.providerName?.trim()
    const distinctBrands = Array.from(
      new Set(list.map((m) => detectModelBrand(m.id, m.name)).filter((b) => b !== 'generic')),
    )
    const soleBrand: ModelBrand = distinctBrands.length === 1 ? distinctBrands[0]! : 'generic'

    if (explicitName) {
      groups.push({ key, label: explicitName, brand: soleBrand, models: list })
      continue
    }

    if (key === '__default__') {
      groups.push({
        key,
        label: agentName || t('默认模型', 'Default models'),
        brand: soleBrand,
        models: list,
      })
      continue
    }

    const lowered = key.toLowerCase()
    const known = KNOWN_PROVIDER_NAMES.find(([re]) => re.test(lowered))
    if (known) {
      groups.push({
        key,
        label: t(known[1][0], known[1][1]),
        brand: known[2] !== 'generic' ? known[2] : soleBrand,
        models: list,
      })
      continue
    }

    if (isOpaqueProviderId(key)) {
      opaqueIndex += 1
      const base =
        soleBrand !== 'generic'
          ? `${modelBrandLabel(soleBrand, t)} · ${t(`通道 ${opaqueIndex}`, `Channel ${opaqueIndex}`)}`
          : t(`自定义通道 ${opaqueIndex}`, `Custom channel ${opaqueIndex}`)
      groups.push({
        key,
        label: base,
        brand: soleBrand,
        models: list,
      })
      continue
    }

    groups.push({
      key,
      label: key.replace(/[-_]+/g, ' '),
      brand: soleBrand,
      models: list,
    })
  }
  // Keep channel numbering and the ordering of all other entries stable.
  // The current model should be visible even before expanding the first 40.
  if (current) {
    for (const [index, group] of groups.entries()) {
      const row = group.models.findIndex((m) => isCatalogModel(m, current))
      if (row < 0) continue
      if (row > 0) group.models.unshift(...group.models.splice(row, 1))
      if (index > 0) groups.unshift(...groups.splice(index, 1))
      break
    }
  }
  return groups
}
