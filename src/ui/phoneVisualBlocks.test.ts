import assert from 'node:assert/strict'
import test from 'node:test'
import { createReader, tableRows } from './markdown'
import { present } from './phoneVisual'
import { spokenReply } from './phoneVisualBlock'
import { phoneCitations } from './phoneCitations'
import { presentation } from './phoneSkills'

const fence = '\x60'.repeat(3)
const start = fence + 'kivio\n'
const intro = '本轮查到两款浏览器的更新。'
const table = {
  type: 'table', title: 'Ardia 与 Aside', columns: ['浏览器', '版本'],
  rows: [['Ardia', '0.2.52'], ['Aside', '组件 2.26.1220.18']],
}
const url = 'https://ardia.dev/release-notes/0.2.52'
const details = '**Ardia 更新**\n\n- 功能一\n- 功能二\n\n来源：' + url + '\n\n**Aside 更新**\n\n- 同步'
const head = intro + '\n\n' + start
const json = JSON.stringify(table)
const sample = head + json + '\n\n' + details

test('read-aloud skips failed blocks and speaks a recovered table in row order', () => {
  const speech = spokenReply(present(sample).plain)
  assert.match(speech, /Ardia，0\.2\.52\nAside，组件 2/)
  assert.doesNotMatch(speech, /"type"|\||---/)
  const fallback = spokenReply(present(head + '{"type":"bad","title":"raw"}\n\n' + details).plain)
  assert.ok(fallback.endsWith(details))
  assert.doesNotMatch(fallback, /raw|kivio/)
})

test('a comparison and its following release notes, links and lists survive a missing or late terminator', () => {
  for (const input of [sample, sample + '\n' + fence, head + json + '\n' + fence + '\n' + details,
    head + json + fence + '\n\n' + details, sample.replace(/\n/g, '\r\n')]) {
    const view = present(input)
    assert.ok(view.body.startsWith(intro))
    assert.ok(view.body.replace(/\r/g, '').endsWith(details))
    assert.doesNotMatch(view.plain, /"rows"|kivio|\x60\x60\x60/)
    const blocks = createReader()(view.body)
    assert.equal(blocks.some(b => b.kind === 'code'), false)
    const tables = blocks.filter(b => b.kind === 'table')
    assert.equal(tables.length, 1)
    assert.deepEqual(tableRows(tables[0].body), [table.columns, ...table.rows])
    const cited = phoneCitations(view.body, { prompt: 'compare', citations: [{ url, kind: 'body', title: 'Notes' }] })
    assert.equal(cited.positions.length, 1)
    assert.equal(cited.sources[0].url, url)
    assert.match(cited.body, /功能二\[1\]\r?\n\r?\n\*\*Aside 更新/)
    assert.doesNotMatch(cited.body, /来源：|https:\/\//)
  }
})

test('a streaming object never flashes raw JSON, even at its final brace or during the closing fence', () => {
  const full = head + json + '\n' + fence + '\n\n' + details
  for (let i = head.length; i <= full.length; i++) {
    const current = present(full.slice(0, i), true)
    assert.doesNotMatch(current.body, /kivio|"type"|\x60/)
    assert.equal(current.body.startsWith(intro), true)
    if (i < head.length + json.length) assert.equal(current.loading, true)
  }
  assert.deepEqual(present(full, true), present(full))
})

test('object boundaries ignore escaped quotes, braces and nested rows, real code remains unchanged', () => {
  const literal = 'top } "quote" \\ { end'
  const chart = JSON.stringify({ type: 'bar', title: literal, items: [['A', 1], ['B', 2]] }, null, 2)
  const code = [fence + 'ts', 'const n = 2', fence].join('\n')
  for (const marker of [fence, '~~~', '~~~~', fence + '\x60']) {
    const raw = [code, marker + 'kivio', chart, '', details, '', code].join('\n')
    const view = present(raw)
    assert.equal(view.visual?.title, literal)
    assert.equal(view.body, code)
    assert.equal(view.suffix, details + '\n\n' + code)
    const nested = marker + 'md\n' + sample + '\n' + marker
    assert.equal(present(nested).body, nested)
  }
  for (const raw of [code, fence + 'json\n' + json, '    ' + start + json, '~~~ts\n' + sample]) {
    assert.deepEqual(present(raw), { body: raw, plain: raw })
  }
})

test('unreadable card data stays inert and never traps the paragraphs that follow', () => {
  for (const broken of [json.slice(0, -2), json + 'oops', json.replace('0.2.52', 'www.bad.example'),
    JSON.stringify({ ...table, action: 'execute' }), '{"type":"table","title":"' + 'x'.repeat(8000) + '"}']) {
    const raw = head + broken + '\n\n' + details
    const view = present(raw)
    assert.equal(view.visual, undefined)
    const blocks = createReader()(view.body)
    assert.equal(blocks.find(b => b.kind === 'code')?.body, broken)
    assert.ok(blocks.some(b => b.kind === 'text' && b.body.includes('Aside 更新')))
    assert.equal(blocks.some(b => b.kind === 'table'), false)
  }
})

test('single newlines, delayed markers, anonymous code and inline markers keep their roles', () => {
  const malformed = head + json.slice(0, -4)
  for (const more of ['后面的正文', 'More context', '[来源](https://example.org)']) {
    assert.equal(createReader()(present(malformed + '\n' + more).body).at(-1)?.body, more)
  }
  const code = [fence, 'println(2)', fence].join('\n')
  const withCode = present(head + json + '\n\n' + code)
  assert.equal(createReader()(withCode.body).at(-1)?.body, 'println(2)')
  const sentence = '标记 ' + fence + ' 出现在这里'
  assert.ok(present(head + json + '\n' + sentence + '\n' + fence).body.endsWith(sentence))
})

test('only bounded, inert rectangular tables convert to native Markdown', () => {
  const render = (data: unknown) => present(start + JSON.stringify(data) + '\n' + fence)
  const other = render({ type: 'table', headers: ['名称', '说明'], items: [['一', 0], ['二', null], ['三', true]] })
  assert.match(other.body, /\| 一 \| 0 \|\n\| 二 \|  \|\n\| 三 \| true \|/)
  for (const patch of [
    { columns: ['a'] }, { columns: ['x', ''] }, { columns: ['x', 'y', 'z'] }, { headers: ['a', 'b'] },
    { rows: [] }, { rows: [['a']] }, { rows: [['a', { value: 5 }]] }, { command: 'run' },
    ...['a|b', '\x60', '\n###', '[tap](app:local)', '<x>', 'https://example.com', '\u202e', 'x'.repeat(161)]
      .map(s => ({ rows: [['a', s]] })),
  ]) {
    const view = render({ ...table, ...patch })
    assert.equal(view.visual, undefined)
    assert.equal(createReader()(view.body)[0].kind, 'code')
  }
})

test('the shared presentation prompt distinguishes the chart view from the card type and closes its example', () => {
  assert.doesNotMatch(presentation, /逐项核对用table/)
  const example = present(presentation)
  assert.equal(example.visual?.type, 'line')
  assert.equal(example.visual?.view, 'table')
  assert.equal(presentation.split(fence).length, 3)
})
