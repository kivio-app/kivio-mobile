import test from 'node:test'
import assert from 'node:assert/strict'
import type { Turn, ToolEvent } from '../../modules/kivio-agent'
import { directCitation, phoneCitations } from './phoneCitations'

const notes = 'https://docs.aurora.dev/changelog/native'
const release = 'https://github.com/aurora/browser/releases/tag/v2.4'
const post = 'https://x.com/aurora/status/123456789'
const turn: Turn = {
  prompt: '查一下两个来源',
  citations: [
    { url: release, kind: 'body', title: 'Release' },
    { url: notes, kind: 'snippet', title: '  Release   notes  ' },
    { url: post, kind: 'title', title: 'Status' },
  ],
}
const event: ToolEvent = {
  kind: 'search', target: '网页', state: 'done',
  links: [{ label: 'PRIVATE_FIXTURE', url: release }, { label: 'Unmentioned', url: notes }],
}
const legacy: Turn = { prompt: '旧对话', activity: [event] }
const show = (body: string, data: Turn = turn) => {
  const result = phoneCitations(body, data)
  let offset = 0
  for (const p of result.positions) {
    assert.ok(p.start >= offset && p.end <= result.body.length)
    assert.equal(result.body.slice(p.start, p.end), '[' + p.id + ']')
    assert.equal(result.sources[p.id - 1]?.id, p.id)
    offset = p.end
  }
  return result
}

test('numbers follow first mention and the same source keeps its id across paragraphs and cards', () => {
  const body = '🔎 [更新日志](' + notes + ')，见 <' + release + '>。\n\n\u2063\n\n后续见 ' + notes + '。'
  const result = show(body)
  assert.equal(result.body, '🔎 更新日志[1]，见 [2]。\n\n\u2063\n\n后续见 [1]。')
  assert.deepEqual(result.positions.map(p => p.id), [1, 2, 1])
  assert.deepEqual(result.sources.map(s => [s.id, s.url, s.kind, s.title]), [
    [1, notes, 'snippet', 'Release notes'], [2, release, 'body', 'Release'], [3, post, 'title', 'Status'],
  ])
  assert.deepEqual(show(body), result)
})

test('attach just one exact native receipt to its preceding paragraph, including CRLF', () => {
  const result = show('Web · Current version 2.4\r\n' + release + '\r\n\r\nX 上的帖子\r\n' + post)
  assert.equal(result.body, 'Web · Current version 2.4[1]\r\n\r\nX 上的帖子[2]')
  assert.deepEqual(result.positions.map(p => p.id), [1, 2])
})

test('an independent bibliography cannot assign all links to the last claim', () => {
  for (const list of [
    '\n\n来源：\n- ' + notes + '\n- ' + release,
    '\n\n**Sources:**\n1. ' + notes + '\n2. ' + release,
    '\n\n## 参考资料\n- [产品日志](' + notes + ')\n- [版本信息](' + release + ')',
    '\n' + notes + '\n' + release + '\n',
    '\n\n' + notes + '\n\n' + release,
  ]) {
    const result = show('Version notes.\n\nUnrelated statement.' + list)
    assert.equal(result.body, 'Version notes.\n\nUnrelated statement.')
    assert.deepEqual(result.positions, [])
    assert.deepEqual(result.sources.map(s => s.url), [notes, release, post])
  }
  assert.equal(show('Answer.\n\n来源：\n- ' + notes + '\n- 普通文本').body, 'Answer.\n\n来源：\n- [1]\n- 普通文本')
})

test('between a table and a warning a list becomes one row of anchors with no heading or bullets', () => {
  const table = '| Publisher | Time |\n|---|---|\n| A | 14:00 |\n| B | 15:00 |'
  const middle = '\n\n**来源链接：**\n\n- [1](' + release + ')\n- [' + notes + '](' + notes + ')\n- <' + post + '>\n- ' + release
  const note = '\n\n**需要注意：**\n\n- 保留这条说明'
  const result = show(table + middle + note)
  assert.equal(result.body, table + '\n[1][2][3]' + note)
  assert.deepEqual(result.positions.map(p => p.id), [1, 2, 3])
  assert.equal(show('第一项<' + release + '>' + middle + note).body, '第一项[1][2][3]' + note)
  const mixed = show(table + middle + '\n- 数据延迟' + note)
  assert.match(mixed.body, /来源链接/)
  assert.ok(mixed.body.includes('数据延迟'))
})

test('a bold heading after compacted table citations starts a new paragraph exactly once', () => {
  for (const nl of ['\n', '\r\n']) {
    const table = ['| A | B |', '|---|---|', '| 1 | 2 |'].join(nl)
    for (const gap of [nl, nl + nl]) {
      const result = show([table, '', 'Sources:', '- ' + notes, '- ' + release].join(nl) + gap + '**Details**')
      assert.equal(result.body, table + nl + '[1][2]' + nl + nl + '**Details**')
      assert.deepEqual(result.positions.map(point => point.id), [1, 2])
    }
  }
})

test('only generated references are active, even with an identical original number', () => {
  const result = show('List [1] 文本 [23] [4](' + notes + ') end [1]')
  assert.equal(result.body, 'List [1] 文本 [23] [1] end [1]')
  assert.equal(result.positions.length, 1)
  assert.equal(result.positions[0].start, result.body.indexOf('[1] end'))
  assert.deepEqual(show('No URL [1] [2]').positions, [])
  assert.deepEqual(show('', turn).sources, [])
})

test('only a verified native reference can open immediately', () => {
  const native = show(release)
  assert.ok(native.sources.every(directCitation))
  assert.equal(directCitation({ ...native.sources[0] }), false)
  assert.equal(directCitation(show(release, legacy).sources[0]), false)
  assert.deepEqual(show(release, { ...turn, error: 'failed' }).sources, [])
})

test('inline citation labels disappear without swallowing a sentence, table separator or ordinary link', () => {
  const body = '第一项（来源：[发布说明](' + notes + ')），第二项 [来源链接](' + release + ')。\n' +
    '旧版本\n来源：<' + notes + '>\n\n|产品|版本|\n|---|---|\n|A|2.4<' + release + '><' + release + '>|' +
    '\n|B|3.0 ' + notes + '|'
  const result = show(body)
  assert.equal(result.body, '第一项[1]，第二项 [2]。\n旧版本[1]\n\n|产品|版本|\n|---|---|\n|A|2.4[2]|\n|B|3.0 [1]|')
  assert.deepEqual(result.positions.map(p => p.id), [1, 2, 1, 2, 1])
  assert.equal(show('说明 **来源：** [' + notes + '](' + notes + ')').body, '说明[1]')
  assert.equal(show('See [Release](' + release + ')').body, 'See Release[1]')
  assert.equal(show('版本\n[发布说明](' + release + ')').body, '版本\n发布说明[1]')
  assert.equal(show('版本 [来源](https://other.dev/)').body, '版本 [来源](https://other.dev/)')
})

test('leave image destinations, code and unrelated Markdown untouched', () => {
  for (const body of [
    '\x60' + notes + '\x60 and \x60\x60' + release + '\x60\x60',
    '\x60\x60\x60txt\n' + notes + '\n\x60\x60\x60',
    '~~~\n[Release](' + release + ')\n~~~',
    '    ' + notes,
    '| URL | Version |\n|--|--|\n| \x60' + notes + '\x60 | 2.4 |',
    '![image](' + notes + ')',
    '[ordinary](https://other.dev/)',
    '[' + notes + '](https://other.dev/)',
    '[id]: ' + notes,
    '\\[link](' + notes + ')',
    '[link](' + notes + ')(https://other.dev/)',
  ]) {
    const result = show(body)
    assert.equal(result.body, body)
    assert.deepEqual(result.positions, [])
  }
})

test('reject partial and disguised matches while preserving punctuation and parentheses', () => {
  for (const body of [
    notes + '2', notes + '/other', notes + '?token=private', notes + '#unrelated',
    notes + '.evil', 'https://other.dev/?url=' + notes, 'https://other.dev/path/' + notes,
    'prefix' + notes, notes.replace('/native', '/../changelog/native'),
    '[Link](' + notes + '?signature=private)',
  ]) {
    assert.deepEqual(show(body).positions, [], body)
    assert.equal(show(body).body, body)
  }
  assert.equal(show('See (' + notes + '), then ' + post + '.').body, 'See ([1]), then [2].')
  const wiki = 'https://en.wikipedia.org/wiki/Aurora_(browser)'
  assert.equal(show('[Wiki](' + wiki + ')', {
    prompt: 'wiki', citations: [{ url: wiki, title: 'Wiki', kind: 'body' }],
  }).body, 'Wiki[1]')
})

test('only allow public HTTPS paths and narrowly scoped structured provider queries', () => {
  const bad = [
    'http://aurora.dev/', 'javascript:alert(1)', 'intent://app', 'file:///cache/a', 'https://localhost/',
    'https://127.0.0.1/a', 'https://[::1]/a', 'https://0x7f000001/', 'https://host.local/a', 'https://host.lan/',
    'https://user:pass@aurora.dev/', 'https://aurora.dev:8443/', 'https://aurora.dev/login',
    'https://aurora.dev/session/private', 'https://aurora.dev/token/', 'https://aurora.dev/%74oken/a',
    'https://aurora.dev/a%2fb', 'https://aurora.dev/%2574oken', 'https://aurora.dev/%0d',
    'https://aurora.dev/%E2%80%AE', 'https://aurora.dev/path#token=private', notes + '?%74oken=private',
    notes + '?page=2&secret=x', notes + '?page=2&page=3', notes + '?id=1', notes + '%',
    'https://x.com/messages/123', 'https://x.com/aurora', 'https://x.com/aurora/status/123?private=1',
    'https://aurora.dev/installer.exe', 'https://aurora.dev/' + 'long'.repeat(110),
    'https://en.wikipedia.org/?token=private', 'https://news.ycombinator.com/login?id=97',
  ]
  for (const url of bad) {
    const result = show(url, { prompt: '', citations: [{ url, kind: 'body', title: 'Source' }] })
    assert.deepEqual(result, { body: url, positions: [], sources: [] }, url)
  }
  for (const url of [notes + '?page=2', 'https://en.wikipedia.org/?curid=1001', 'https://news.ycombinator.com/item?id=991']) {
    assert.equal(show(url, { prompt: '', citations: [{ url, title: '', kind: 'title' }] }).body, '[1]')
  }
})

test('native metadata is authoritative and private results do not produce references', () => {
  for (const data of [
    { prompt: 'test' }, { ...legacy, citations: [] }, { ...legacy, citations: null } as unknown as Turn,
    { ...turn, privateResult: true }, { ...legacy, privateResult: true },
    { ...legacy, citations: [{ url: release, title: 'Title', kind: 'unsupported' }] } as unknown as Turn,
  ]) assert.deepEqual(show(release, data), { body: release, sources: [], positions: [] })
})

test('older search activity only contributes a referenced URL without trusting a legacy label', () => {
  const result = show('Version 2.4\n' + release, legacy)
  assert.deepEqual(result.sources, [{ id: 1, url: release, host: 'github.com', title: 'github.com', kind: 'unknown' }])
  assert.equal(result.body, 'Version 2.4[1]')
  assert.deepEqual(show('Unrelated', legacy).sources, [])
  for (const data of [
    { ...event, kind: 'personal_search' }, { ...event, target: 'memory' }, { ...event, kind: 'type' },
    { ...event, kind: 'find_contact' }, { ...event, state: 'running' as const }, { ...event, target: undefined },
  ]) assert.deepEqual(show(release, { ...legacy, activity: [data] }).sources, [])
})

test('merge duplicate native evidence and filter titles independently of verified URLs', () => {
  const result = show(notes, { prompt: 'x', citations: [
    { url: notes, title: 'token=do-not-show', kind: 'unknown' },
    { url: notes.replace('docs.', 'DOCS.'), title: 'Verified source', kind: 'body' },
    { url: notes, title: 'Different title', kind: 'snippet' },
    { url: post, title: '\u202Eunsafe', kind: 'title' },
  ] })
  assert.deepEqual(result.sources.map(s => [s.title, s.kind]), [['Verified source', 'body'], ['x.com', 'title']])
})

test('legacy provider names cannot endorse a URL on a different website', () => {
  for (const [target, url] of [
    ['GitHub Release', release], ['X (Web)', post], ['X', post],
    ['Hacker News', 'https://news.ycombinator.com/item?id=341'],
    ['Wikipedia', 'https://en.wikipedia.org/?curid=341'],
  ]) {
    const data: Turn = { prompt: '', activity: [
      { ...event, target, links: [{ label: 'A', url }, { label: 'B', url: notes }] },
    ] }
    const result = show(url + ' and ' + notes, data)
    assert.equal(result.body, '[1] and ' + notes)
    assert.deepEqual(result.sources.map(s => s.url), [url])
  }
})

test('a standalone link after a visual card never attaches to the preceding paragraph', () => {
  const divider = '\u2064\u2063\u2063\u2064'
  const body = 'Intro\n' + divider + '\n' + release
  assert.equal(show(body).body, 'Intro\n' + divider + '\n[1]')
})

test('source budget never creates dangling clickable numbers', () => {
  const citations = Array.from({ length: 72 }, (_, index) => ({
    url: notes + '/row-' + index, title: 'Row ' + index, kind: 'body' as const,
  }))
  const text = citations.map(s => 'See ' + s.url).join('\n')
  const result = show(text, { prompt: '', citations })
  assert.equal(result.sources.length, 64)
  assert.equal(result.positions.length, 64)
  assert.ok(result.body.includes('See [64]\nSee ' + notes + '/row-64'))
})
