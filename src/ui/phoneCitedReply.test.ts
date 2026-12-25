import assert from 'node:assert/strict'
import test from 'node:test'
import type { Turn } from '../../modules/kivio-agent'
import { citationCell, citationDigits, citedReply, copyCitedTable, pacedReplyText, referenceText } from './phoneCitedReply'
import { tableRows } from './markdown'
import { tableMetrics } from './tableMetrics'

const first = 'https://example.org/release'
const second = 'https://example.net/details'
const turn: Turn = {
  prompt: 'What changed?',
  citations: [
    { url: first, title: 'Release', kind: 'body' },
    { url: second, title: 'Details', kind: 'snippet' },
  ],
}

test('only tool-backed positions become interactive, including around a visual card', () => {
  const intro = '🚀 [1] \u2063 ' + first
  const tail = second + ' and ' + first
  const cited = citedReply(intro, tail, turn)
  assert.ok(cited && cited.suffix)
  const render = (text: string) => referenceText(text, cited.references, source => '<' + source.url + '>')
  assert.deepEqual(render(cited.body), ['🚀 [1] \u2063 ', '<' + first + '>', ''])
  assert.deepEqual(render(cited.suffix), ['', '<' + second + '>', ' and ', '<' + first + '>', ''])
  assert.equal(render('[1]'), '[1]')
  assert.equal(cited.sources.length, 2)
})

test('plain links and code keep normal markdown behavior', () => {
  const prose = '[elsewhere](https://unrelated.org) `' + first + '`'
  const cited = citedReply(prose + '\n\n' + first, undefined, turn)
  assert.ok(cited)
  assert.equal(cited.body.split('\n\n')[0], prose)
  assert.equal(cited.suffix, undefined)
  assert.equal(citedReply(first, undefined, { prompt: 'No tools' }), undefined)
  assert.equal(referenceText('[2]', undefined, () => 'link'), '[2]')
})

test('a visual-only introduction does not move the suffix above the card', () => {
  const cited = citedReply('', first, turn)
  assert.ok(cited && cited.suffix)
  assert.equal(cited.body, '')
  assert.deepEqual(referenceText(cited.suffix, cited.references, source => source.url), ['', first, ''])
})

test('existing invisible characters cannot absorb a footnote or inflate each occurrence', () => {
  const intro = 'See \u2063' + first
  const cited = citedReply(intro, undefined, turn)
  assert.ok(cited)
  assert.deepEqual(referenceText(cited.body, cited.references, source => source.url), ['See \u2063', first, ''])
  const many = '\u2063'.repeat(1024) + '\n' + Array(100).fill(first).join(' ')
  const large = citedReply(many, undefined, turn)
  assert.ok(large && large.body.length <= many.length)
  assert.equal(large.references?.marker.length, 1)
})

test('ambiguous delimiters preserve both original sections and trusted source list', () => {
  for (const separator of ['\u2064\u2063\u2064', '\u2063\u2062\u2061\u2060\u200b']) {
    const intro = 'Original ' + separator + ' [1]'
    const cited = citedReply(intro, second, turn)
    assert.ok(cited)
    assert.equal(cited.body, intro)
    assert.equal(cited.suffix, second)
    assert.equal(cited.references, undefined)
    assert.equal(cited.sources.length, 2)
  }
})

test('only marked notes become superscripts and letters or digits on either side stay separate', () => {
  assert.deepEqual([1, 10, 64].map(citationDigits), ['¹', '¹⁰', '⁶⁴'])
  const cited = citedReply('[1][' + first + '](' + first + ')[2](' + second + ')', undefined, turn)
  assert.ok(cited?.references)
  assert.equal(citationCell(cited.body, cited.references, 'measure'), '[1]¹²')
  assert.equal(citationCell(cited.body, cited.references, 'data'), '[1]')
  const note = cited.references.marker + '[1]' + cited.references.marker
  assert.equal(citationCell('1' + note + '2', cited.references, 'data'), '1 2')
  assert.equal(citationCell('1[1]2', cited.references, 'data'), '1[1]2')
})

test('a paced stream never replays partial URLs from an already resolved source', () => {
  const intro = '图表 🚀 İstanbul '
  const text = intro + first + '，数据'
  for (let i = 1; i < first.length; i++)
    assert.equal(pacedReplyText(intro + first.slice(0, i), text), intro)
  assert.equal(pacedReplyText(intro + first, text), intro + first)
  assert.equal(pacedReplyText(text, text), text)
  assert.equal(pacedReplyText('replaced', text), 'replaced')
  const markdown = '[link](' + second + ')'
  assert.equal(pacedReplyText(markdown.slice(0, -1), markdown), '[link](')
  assert.equal(pacedReplyText(markdown, markdown + ' fine'), markdown)
  assert.equal(pacedReplyText('<' + first, '<' + first + '>'), '<')
})

test('chart data and widths exclude marker characters while table copy retains original labels and URLs', () => {
  const other = '| A | B |\n| -- | -- |\n| 1 | 2 |'
  const table = [
    '| 年 | [价格](' + first + ') |',
    '| -- | --: |',
    '| 2024 | 0[1](' + first + ') |',
    '| 2025 | -2.5[2](' + second + ') |',
  ].join('\n')
  const cited = citedReply(other, other + '\n\n' + table, turn)
  assert.ok(cited?.suffix && cited.references)
  const raw = cited.suffix.split('\n\n')[1]
  assert.ok(raw.includes(cited.references.marker))
  const rows = tableRows(raw)
  assert.ok(rows)
  const data = rows.map(row => row.map(cell => citationCell(cell, cited.references, 'data')))
  const layout = rows.map(row => row.map(cell => citationCell(cell, cited.references, 'measure')))
  assert.deepEqual(layout, [['年', '价格¹'], ['2024', '0¹'], ['2025', '-2.5²']])
  assert.deepEqual(tableMetrics(data).get(1), {
    type: 'line', title: '价格', unit: '', items: [{ label: '2024', value: 0 }, { label: '2025', value: -2.5 }],
  })
  assert.equal(copyCitedTable(raw, cited.references, 'b1'), table)
  assert.equal(copyCitedTable(other, cited.references, 'a0'), other)
  const fallback = copyCitedTable(raw, cited.references)
  assert.ok(fallback.includes(first) && fallback.includes(second) && !fallback.includes(cited.references.marker))
})
