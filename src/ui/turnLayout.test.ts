import test from 'node:test'
import assert from 'node:assert/strict'
import { readWindow } from '../core/chat'
import type { Artifact, Message, MessageSegment } from '../core/types'
import { buildInterleavedTurnBlocks, readImages } from './turnLayout'
import { partitionTurnTools, type MessageTool } from './mcpReceipts'

const image = (id: string): Artifact => ({ id, name: id + '.png', mimeType: 'image/png', path: '/a/' + id + '.png' })
const segment = (order: number, value: string, kind: MessageSegment['kind'] = 'text'): MessageSegment => ({
  order, id: 'seg' + order, kind, phase: 'plain', ...(kind === 'tool' ? { toolCallId: value } : { text: value }),
})
const call = (id: string, mode: string, ids: string[], status = 'completed') => ({
  id, name: 'present_artifacts', source: 'native', status,
  structured_content: { type: 'artifact_presentation', mode, caption: 'Preview', artifact_ids: ids, secret: 'not for display' },
})
function load(tools: unknown[], segments: MessageSegment[], artifacts: Artifact[], content = 'AB') {
  return readWindow({
    success: true, history_start: 0, history_total: 1, conversation: {
      id: 'c', updated_at: 1, revision: 1, messages: [
        { id: 'm', role: 'assistant', timestamp: 1, content, segments, tool_calls: tools, artifacts },
      ],
    },
  }, 'c').chat.messages[0]!
}
function project(m: Message, history?: Map<string, Artifact>) {
  const { workTools, sendToUserTexts } = partitionTurnTools(m.tools)
  return buildInterleavedTurnBlocks(m.segments, workTools, m.reasoning, { ...m, history, sent: sendToUserTexts })
}
function sequence(m: Message, history?: Map<string, Artifact>) {
  return project(m, history)?.map(b => b.kind === 'text' ? b.text : b.kind === 'work'
    ? [b.reasoning, ...b.tools.map(t => t.name)].filter(Boolean).join('/')
    : b.html?.attachmentId ?? b.artifacts.map(a => a.name).join(','))
}
const order = [segment(0, 'A'), segment(1, 'show', 'tool'), segment(2, 'check', 'reasoning'), segment(3, 'B')]

test('the host preview stays between prose and later reasoning in a stream and after reload', () => {
  const m = load([call('show', 'preview', ['art_a', 'art_a'])], [...order].reverse(), [image('art_draft'), image('art_a')])
  for (const streaming of [true, false]) {
    assert.deepEqual(sequence({ ...m, streaming }), ['A', 'art_a.png', 'check', 'B'])
  }
  assert.deepEqual(m.tools?.[0]?.structured, { type: 'artifact_presentation', mode: 'preview', caption: 'Preview', artifactIds: ['art_a'] })
  const preview = project(m)?.[1]
  assert.equal(preview?.kind === 'delivery' && preview.caption, 'Preview')
})

test('text and thinking stay ordered without a tool, including a partial transcript and a missing answer', () => {
  const m = load([], [segment(0, 'A'), segment(1, 'why', 'reasoning'), segment(2, 'B')], [])
  assert.deepEqual(sequence(m), ['A', 'why', 'B'])
  assert.deepEqual(sequence({ ...m, content: 'B' }), ['A', 'why', 'B'])
  assert.deepEqual(sequence({ ...m, content: 'C' }), ['A', 'why', 'B', 'C'])
  assert.deepEqual(sequence({ ...m, segments: m.segments?.slice(0, 2), content: 'B' }), ['A', 'why', 'B'])
})

test('same-step ordering follows desktop phases and does not mutate saved order', () => {
  const a = { ...segment(0, 'A'), stepNumber: 1, round: 1 }
  const reason = { ...segment(1, 'first', 'reasoning'), phase: 'synthesis', stepNumber: 1, round: 1 }
  const m = load([], [a, reason, segment(2, 'second', 'reasoning'), segment(3, 'B')], [])
  assert.deepEqual(sequence(m), ['first', 'A', 'second', 'B'])
  assert.deepEqual(m.segments?.map(s => s.text), ['A', 'first', 'second', 'B'])
})

test('history lookup only resolves requested IDs and repeated previews show once', () => {
  const m = load([call('show', 'preview', ['art_x']), call('again', 'preview', ['art_x'])],
    [...order, segment(4, 'again', 'tool')], [])
  assert.deepEqual(sequence(m, new Map([['art_x', image('art_x')], ['art_y', image('art_y')]])), ['A', 'art_x.png', 'check', 'B'])
})

test('a real inline image wins over a preview but a markdown example does not', () => {
  const a = '![x](artifact:art_x)'
  const m = load([call('show', 'preview', ['art_x'])], [...order.slice(0, 3), segment(3, a)], [image('art_x')], a)
  assert.deepEqual(sequence(m), ['A', 'check', a])
  assert.deepEqual(sequence({ ...m, content: '`' + a + '`', segments: [segment(0, '`' + a + '`'), order[1]!] }),
    ['`' + a + '`', 'art_x.png'])
})

test('a prepared selection waits until completion, suppresses intermediate files and excludes cited ones', () => {
  const m = load([call('show', 'prepare', ['art_x', 'art_y'])],
    [segment(0, 'show', 'tool'), segment(1, '![x](artifact:art_x)')], [image('art_draft'), image('art_x'), image('art_y')], '![x](artifact:art_x)')
  assert.deepEqual(sequence({ ...m, streaming: true }), ['present_artifacts', m.content])
  assert.deepEqual(sequence(m), ['present_artifacts', m.content, 'art_y.png'])
})

test('read inputs are not delivered even if the host mirrors them on the message', () => {
  const photo = image('art_cat')
  const tools: MessageTool[] = [{ id: 'show', name: 'read', status: 'success', artifacts: [photo] },
    { id: 'card', name: 'render', status: 'completed', htmlRender: { attachmentId: 'card', title: 'Report', height: 260 } }]
  const m = load([], [...order, segment(4, 'card', 'tool'), segment(5, 'C')], [photo], 'ABC')
  assert.deepEqual(sequence({ ...m, tools }), ['A', 'read', 'check', 'B', 'card', 'C'])
})

test('failed, sensitive or foreign calls cannot promote a preview from unrelated history', () => {
  const native = call('show', 'preview', ['art_x'])
  for (const tool of [{ ...native, status: 'failed' }, { ...native, source: 'external_cli' }, { ...native, sensitive: true }]) {
    const m = load([tool], order, [])
    assert.ok(!sequence(m, new Map([['art_x', image('art_x')]]))?.includes('art_x.png'))
  }
})

test('legacy output paths are scoped to completed external images and stay in delivery order', () => {
  const tools = ['C:\\A\\first.png', '/b/second.webp', 'C:\\A\\first.png', 'https://x/photo.png', '/failed.jpg'].map((result_preview, i) =>
    ({ id: String(i), source: 'external_cli', name: 'image_generation', result_preview, status: i === 4 ? 'error' : 'completed' }))
  const m = load(tools, [], [])
  assert.deepEqual(sequence(m)?.filter(v => /\.(png|webp|jpg)$/.test(v)), ['first.png', 'second.webp'])
  assert.equal(sequence(m)?.at(-1), 'AB')
})

test('read images stay inside their owning work row until explicitly presented', () => {
  const photo = image('art_input')
  for (const name of ['read', 'native__read', 'ReadFile', 'read_file']) {
    const read = { id: 'show', name, status: 'completed', source: 'native', artifacts: [photo] }
    const m = load([read], order, [])
    assert.deepEqual(readImages(m.tools![0]), [photo])
    for (const streaming of [true, false]) {
      assert.deepEqual(sequence({ ...m, streaming }), ['A', name, 'check', 'B'])
    }
    for (const mode of ['preview', 'prepare']) {
      const selected = load([read, call('pick', mode, [photo.id!])], [...order, segment(4, 'pick', 'tool')], [])
      assert.deepEqual(sequence(selected), ['A', name, 'check', 'B', ...(mode === 'prepare' ? ['present_artifacts'] : []), photo.name])
    }
  }
})

test('read metadata is sanitized, unrelated outputs and explicit inline markdown survive', () => {
  const photo = image('art_input')
  const out = image('art_output')
  const tool = { id: 'show', name: 'inspect', source: 'native', status: 'completed', artifacts: [photo],
    structured_content: { type: 'image_read', privateField: 'do not copy' } }
  const m = load([tool], order, [photo, out])
  assert.deepEqual(m.tools![0].structured, { type: 'image_read' })
  assert.deepEqual(sequence(m), ['A', 'inspect', 'check', 'B', out.name])
  const body = '![picked](artifact:art_input)'
  const picked = load([tool], [segment(0, 'show', 'tool'), segment(1, body)], [photo], body)
  assert.ok(!project(picked)?.some(b => b.kind === 'delivery'))
  assert.deepEqual(readImages({ ...m.tools![0], status: 'failed' }), [])
})
