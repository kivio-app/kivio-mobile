import assert from 'node:assert/strict'
import test from 'node:test'
import { createReader } from './markdown'
import { citedReply, referenceText } from './phoneCitedReply'
import { messageDraft, messageValue } from './phoneTextActions'
import { present } from './phoneVisual'
import { replyParagraphs } from './replyParagraphs'
import { sanitizeStreamingInlineMarkdown } from './streamMotion'

const notes = '**新增：** 冬季插画应用图标，桌面版使用原生透明玻璃图标；应用内可检查更新、查看下载进度，支持在不同操作系统一键安装并重启（使用包管理器安装时仍遵循各自说明）；画中画改为接近系统播放器的样式，可在其他应用在前时捏合缩放；画中画能显示视频字幕；文件拖到侧栏、常用应用或分屏即可在新标签页打开；地址栏快捷按钮可在复制链接、书签、分享和页内查找之间选择，复制链接为新默认；标签切换器可显示所有配置文件的最近标签；Memory Saver 按标签体量决定休眠顺序，同站标签共享内存；扩展创建的标签组会出现在侧栏。移动端方面 iPhone 与 Android 增加阅读列表、可定制起始页、自定义站点搜索、最近关闭标签、重复标签清理等，并支持在手机上给标签分组'
const first = 'https://example.org/release'
const second = 'https://example.net/details'
const tail = '（[2](' + second + ')、[1](' + first + ')）。'

test('a dense update between tables gets whitespace without inventing list items or changing copy or quote', () => {
  const table = '| 项目 | 旧版 | 新版 |\n| --- | --- | --- |\n| 启动窗口 | 2 | 1 |'
  const source = [table, '## 版本 0.2.52', notes + tail, '**性能**', table].join('\n\n')
  const turn = { prompt: '查看更新', text: source, citations: [
    { url: first, kind: 'body' as const, title: 'Release' },
    { url: second, kind: 'body' as const, title: 'Details' },
  ] }
  const shown = present(source)
  const cited = citedReply(shown.body, shown.suffix, turn)
  assert.ok(cited)
  const blocks = createReader()(cited.body)
  assert.deepEqual(blocks.map(block => block.kind), ['table', 'heading', 'text', 'text', 'table'])
  const prose = blocks[2].body
  const pieces = replyParagraphs(prose)
  assert.ok(pieces && pieces.length >= 5 && pieces.length < 12)
  assert.equal(pieces.join(''), prose)
  assert.ok(pieces.every(piece => piece.length >= 24 && piece.length < 110))
  assert.ok(pieces.at(-1)?.startsWith('移动端方面'))
  const links: string[] = []
  for (const piece of pieces)
    referenceText(piece, cited.references, source => links.push(source.url))
  assert.deepEqual(links, [second, first])
  const target = { turn, role: 'assistant' as const, text: shown.plain }
  assert.equal(messageValue(target, 'copy'), source)
  assert.equal(messageDraft('quote', messageValue(target, 'quote')).input,
    source.split('\n').map(line => '> ' + line).join('\n') + '\n\n')
  assert.equal(createReader()(cited.body)[2].body, prose)
})

test('every streaming prefix keeps completed groups stable through source links and replay', () => {
  const full = notes + tail
  let sealed: string[] = []
  for (let end = 1; end <= full.length; end++) {
    const body = sanitizeStreamingInlineMarkdown(full.slice(0, end))
    const parts = replyParagraphs(body) ?? [body]
    assert.deepEqual(parts.slice(0, sealed.length), sealed)
    assert.equal(parts.join(''), body)
    sealed = parts.slice(0, -1)
  }
  assert.ok(sealed.length > 2)
  assert.deepEqual(replyParagraphs(full)?.slice(0, -1), sealed)
})

test('complete sentences break only outside emphasis, quotes, parentheses and citations', () => {
  const prose = '这是带有表情 🚀 和版本号 2.5.7 的完整说明，' +
    '（中文括号里有很长的解释；这里还有“嵌套的句子。不要切断”）。' +
    '**加粗标签包含分号；和另一个长句。** 接下来是可以单独阅读的详细说明。' +
    '[1] 用户可以随时切换视图，切换不会影响已经保存的数据。' +
    '后面还有足够长的一段叙述，用来核对这个小节的最后一个句子是否完整。'.repeat(3)
  const groups = replyParagraphs(prose)
  assert.ok(groups && groups.length >= 2)
  assert.equal(groups.join(''), prose)
  assert.ok(groups.some(item => item.includes('解释；这里还有“嵌套的句子。不要切断”')))
  assert.ok(groups.some(item => item.includes('**加粗标签包含分号；和另一个长句。**')))
  assert.ok(groups.every(part => !part.startsWith('[1]')))
  assert.ok(groups.slice(0, -1).every(part => part.endsWith('。')))
})

test('underscore emphasis remains intact after already grouped prose', () => {
  const emphasis = '__' + '这一段加粗文字包含多个句子，也包含足以触发分段的中文标点。'.repeat(8) + '__'
  assert.equal(replyParagraphs(emphasis), undefined)
  const text = notes + '。' + emphasis
  const groups = replyParagraphs(text)
  assert.ok(groups && groups.length > 1)
  assert.ok(groups.at(-1)?.endsWith(emphasis))
  assert.equal(groups.join(''), text)
})

test('short, deliberately formatted and unbroken prose is untouched', () => {
  for (const text of [
    '短说明；另一项。'.repeat(7), '正文'.repeat(130), 'a sentence; another. '.repeat(30),
    '    ' + notes, '> ' + notes, '- ' + notes, '1. ' + notes, '* ' + notes, '+ ' + notes,
    '标题\n' + notes, '| ' + notes + ' |', '\x60' + notes + '\x60',
    '$$' + notes + '$$', '\\(' + notes + '\\)', 'https://example.org/' + notes,
    '[' + notes + '](' + first + ')', '“' + notes + '”', '**' + notes + '**',
  ]) assert.equal(replyParagraphs(text), undefined, text.slice(0, 25))
})

test('very long notes have bounded view count without truncation or duplicate characters', () => {
  const text = notes.repeat(250)
  const groups = replyParagraphs(text)
  assert.ok(groups && groups.length <= 32)
  assert.equal(groups.join(''), text)
})
