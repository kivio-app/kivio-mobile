import type { Artifact, HtmlRenderRef, Message, MessageSegment } from '../core/types'
import { extractInlineArtifactIds, generatedImageIds, type MessageTool } from './mcpReceipts'
import { isImageName } from './richMediaUtils'

type Delivery = {
  kind: 'delivery'
  id: string
  artifacts: Artifact[]
  caption?: string
  html?: HtmlRenderRef
}

export type InterleavedTurnBlock =
  | { kind: 'text'; id: string; text: string }
  | { kind: 'work'; id: string; tools: MessageTool[]; reasoning?: string }
  | Delivery

const answerPhases = new Set(['plain', 'synthesis', 'answer', 'partial_answer'])
const phase = (s: MessageSegment) => answerPhases.has(s.phase) ? 'answer' : s.phase
const rank = (s: MessageSegment) => s.kind === 'reasoning' ? 0 : s.kind === 'text' ? 1 : 2

// Mirror the desktop timeline's step ordering, without editing the transcript.
// The saved body may mirror live deltas, only the final answer, or be missing
// from an older set of segments entirely.
function displaySegments(source: readonly MessageSegment[], content: string) {
  const sorted = [...source].sort((a, b) => {
    if (a.stepNumber != null && a.stepNumber === b.stepNumber && a.round === b.round && phase(a) === phase(b)) {
      const delta = rank(a) - rank(b)
      if (delta) return delta
    }
    return a.order - b.order
  })
  const raw: string[] = []
  const parts: string[] = []
  const final: string[] = []
  const visible = sorted.filter(s => {
    if (s.kind !== 'text') return true
    const text = s.text?.trim()
    const answer = phase(s) === 'answer'
    if (answer && text && /^seg_\d+_synthesis_text$/.test(s.id) &&
        (text === parts.join('\n\n') || text === raw.join('').trim())) return false
    raw.push(s.text ?? '')
    if (text) {
      parts.push(text)
      if (answer) final.push(text)
    }
    return !/^seg_\d+_cancelled_synthesis$/.test(s.id)
  })
  const body = content.trim()
  if (body && !parts.includes(body) && body !== raw.join('').trim() &&
      body !== parts.join('\n') && body !== parts.join('\n\n') && body !== final.join('\n\n')) {
    visible.push({ id: 'body-content-fallback', kind: 'text', phase: 'plain', order: Infinity, text: content })
  }
  return visible
}

function cliImage(tool: MessageTool): Artifact | undefined {
  if (tool.source !== 'external_cli' || tool.name !== 'image_generation') return
  const path = tool.output?.trim()
  if (!path || !/^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(path) || /[\r\n\0]/.test(path)) return
  const name = path.replace(/^.*[\\/]/, '')
  if (isImageName(name, '')) return { path, name, mimeType: 'image/*' }
}

// A read consumes a file. Only an explicit presentation, markdown reference
// or a separate producing tool can promote that input into the answer.
function isRead(tool: MessageTool) {
  const action = tool.name.trim().toLowerCase().replace(/^native__/, '').replace(/[-_ ]/g, '')
  return tool.structured?.type === 'image_read' || action === 'read' || action === 'readfile'
}

export function readImages(tool: MessageTool) {
  return isRead(tool) && completed(tool)
    ? tool.artifacts?.filter(a => isImageName(a.name, a.mimeType)) ?? []
    : []
}

type TurnOptions = {
  content: string
  streaming?: boolean
  artifacts?: Artifact[]
  history?: ReadonlyMap<string, Artifact>
  sent?: readonly { text: string }[]
}

// Resolve media at its owning tool boundary. A later preview can select files
// from an earlier turn. History is only a lookup by ID, never a gallery.
export function buildInterleavedTurnBlocks(
  source: readonly MessageSegment[] | undefined,
  tools: Message['tools'],
  reasoning: string | undefined,
  options?: TurnOptions,
): InterleavedTurnBlock[] | null {
  if (!source?.length && !tools?.length && !options?.artifacts?.length) return null
  const pending = new Map(tools?.map(t => [t.id, t]))
  const segments = displaySegments(source ?? [], options?.content ?? '')
  const blocks: InterleavedTurnBlock[] = []
  const files = new Map<string, Artifact>()
  const byPath = new Map<string, Artifact>()
  for (const item of [...(options?.artifacts ?? []), ...(tools ?? []).flatMap(t => t.artifacts ?? [])]) {
    if (item.id) files.set(item.id, item)
    if (item.path) byPath.set(item.path, item)
  }
  const markdown = files.size || options?.history?.size
    ? [...segments.filter(s => s.kind === 'text'), ...(options?.sent ?? [])].map(s => s.text).join('\n\n')
    : ''
  const inline = extractInlineArtifactIds(markdown)
  const used = new Set<string>()
  const presented = new Set<string>()
  const prepared = new Set<string>()
  const seenHtml = new Set<string>()
  const lookup = (id: string) => files.get(id) ?? options?.history?.get(id)
  let fallback = segments.some(s => s.kind === 'reasoning' && s.text?.trim()) ? undefined : reasoning?.trim()
  let hasSelection = false
  let hasDelivery = false
  const inputs = new Set<string>()
  for (const tool of pending.values()) {
    if (isRead(tool)) {
      for (const a of tool.artifacts ?? []) {
        if (!isImageName(a.name, a.mimeType)) continue
        if (a.id) inputs.add(a.id)
        if (a.path) inputs.add(a.path)
        if (!a.id && !a.path) inputs.add(a.dataUrl || a.name)
      }
    }
    const info = tool.structured
    if (tool.source !== 'native' || tool.name !== 'present_artifacts' ||
        info?.type !== 'artifact_presentation' || !Array.isArray(info.artifactIds) || !completed(tool)) continue
    for (const id of info.artifactIds) {
      if (typeof id !== 'string') continue
      hasSelection = true
      const target = info.mode === 'prepare' ? prepared : presented
      target.add(id)
    }
  }
  function work(id: string, tool?: MessageTool, thought?: string) {
    const prev = blocks.at(-1)
    const group = prev?.kind === 'work' ? prev : undefined
    if (group && (!thought || !group.tools.length)) {
      if (tool) group.tools.push(tool)
      if (thought) group.reasoning = group.reasoning ? group.reasoning + '\n\n' + thought : thought
    } else {
      blocks.push({ kind: 'work', id, tools: tool ? [tool] : [], reasoning: thought })
    }
  }
  function deliver(id: string, candidates: (Artifact | undefined)[], html?: HtmlRenderRef, caption?: string, generated = false) {
    const exclude = generated ? extractInlineArtifactIds(markdown, true) : inline
    const artifacts = candidates.filter((a): a is Artifact => {
      if (!a || (a.id && exclude.has(a.id))) return false
      const key = a.id || a.path || a.name
      if (used.has(key) || (a.path && used.has(a.path))) return false
      used.add(key)
      if (a.path) used.add(a.path)
      return true
    })
    if (html && seenHtml.has(html.attachmentId)) html = undefined
    if (html) seenHtml.add(html.attachmentId)
    if (!artifacts.length && !html) return
    hasDelivery = true
    blocks.push({ kind: 'delivery', id: 'delivery:' + id, artifacts, html, caption })
  }
  function placeTool(id: string, tool: MessageTool) {
    pending.delete(tool.id)
    const info = tool.structured
    const preview = completed(tool) && tool.source === 'native' && tool.name === 'present_artifacts' &&
      info?.type === 'artifact_presentation' && Array.isArray(info.artifactIds)
    const images = completed(tool) && !preview ? generatedImageIds(tool) : undefined
    if (fallback) {
      work('thought:' + id, undefined, fallback)
      fallback = undefined
    }
    if (preview && info.mode !== 'prepare') {
      deliver(id, (info.artifactIds as string[]).map(lookup), undefined,
        typeof info.caption === 'string' ? info.caption : undefined)
      return
    }
    if (images) {
      deliver(id, images.map(lookup), undefined, undefined, true)
      return
    }
    if (!tool.htmlRender) work(id, tool)
    if (!completed(tool) || preview) return
    const cli = cliImage(tool)
    const items = tool.artifacts?.filter(item => (!item.id || !hasSelection) &&
      !(isRead(tool) && isImageName(item.name, item.mimeType))) ?? []
    if (cli?.path) items.push(byPath.get(cli.path) ?? cli)
    deliver(id, items, tool.htmlRender)
  }
  // Unsegmented legacy calls still have a reliable relative order.
  if (!segments.some(s => s.kind === 'tool')) {
    for (const tool of pending.values()) placeTool('tool:' + tool.id, tool)
  }
  for (const s of segments) {
    if (s.kind === 'tool' && s.toolCallId) {
      const tool = pending.get(s.toolCallId)
      if (tool) placeTool(s.id, tool)
    } else if (s.kind === 'reasoning') {
      const text = s.text?.trim() ? s.text : fallback
      if (text) work(s.id, undefined, text)
      fallback = undefined
    } else if (s.kind === 'text' && s.text) {
      if (fallback) {
        work('thought:' + s.id, undefined, fallback)
        fallback = undefined
      }
      const prev = blocks.at(-1)
      if (prev?.kind === 'text' && s.id !== 'body-content-fallback') prev.text += s.text
      else if (s.text.trim()) blocks.push({ kind: 'text', id: s.id, text: s.text })
    }
  }
  for (const tool of pending.values()) placeTool('tool:' + tool.id, tool)
  if (fallback) work('thought', undefined, fallback)
  const tail = (options?.artifacts ?? []).filter(a =>
    (!a.id || !hasSelection) && !inputs.has(a.id || a.path || a.dataUrl || a.name) && !(a.path && inputs.has(a.path)))
  if (!options?.streaming) {
    for (const id of prepared) {
      const item = lookup(id)
      if (item && !presented.has(id)) tail.push(item)
    }
  }
  deliver('remaining', tail)
  // Keep the fast path for a single conventional work group followed by
  // the plain reply. A partial or richer timeline must keep its own text.
  const firstText = blocks.findIndex(b => b.kind === 'text')
  if (!hasDelivery && !hasSelection && blocks.length <= (firstText < 0 ? 1 : 2) &&
      (firstText < 0 || firstText === blocks.length - 1) &&
      (!options || (blocks.find(b => b.kind === 'text')?.text ?? '') === options.content &&
        (blocks.find(b => b.kind === 'work')?.reasoning ?? '') === (reasoning ?? ''))) return null
  return blocks
}

function completed(tool: MessageTool) {
  return /^(?:success|completed|succeeded|done)$/i.test(tool.status)
}
