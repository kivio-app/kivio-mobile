import test from 'node:test'
import assert from 'node:assert/strict'
import {
  artifactLink,
  bareWebUrl,
  createReader,
  fileLink,
  imageLink,
  isErrorDetailsFence,
  parseBoldInlineSegments,
  parseQuoteAlert,
  relativePathInRoot,
  streamingTableRows,
  tableAlignments,
  tableRows,
  unescapeMarkdownText,
  webLink,
} from './markdown'
import { formatLatexMath, looksLikeInlineDollarMath } from './mathFormat'
import { cleanPreviewText } from './catalog'
import { formatCodeLanguage, highlightCode } from './codeHighlight'
import {
  MediaLruCache,
  buildThemedHtml,
  decodeDataUrlText,
  formatTokenCount,
  goalStatusInfo,
  isImageName,
  isTextDataUrl,
} from './richMediaUtils'
import { light, night } from './palette'

const fence = '\x60'.repeat(3)
test('every streamed prefix produces the same text blocks as a cold parse, including partial fence and emoji', () => {
  const input = [
    '# 标题',
    '**Bold** 💬',
    '',
    '> 引用',
    '',
    '|a|b|',
    '|---|---|',
    '|1|2|',
    '',
    fence + 'ts',
    'const value=1;',
    '',
    fence,
    'after',
    '',
    '~~~shell',
    'echo foo',
    '~~~',
    'fin',
  ].join('\r\n')
  const stream = createReader()
  for (let i = 0; i <= input.length; i++) {
    const prefix = input.slice(0, i)
    assert.deepEqual(stream(prefix), createReader()(prefix))
  }
  const parsed = stream(input)
  assert.deepEqual(
    parsed.map((b) => b.kind),
    ['heading', 'text', 'quote', 'table', 'code', 'text', 'code', 'text'],
  )
  assert.equal(parsed[4].language, 'ts')
  assert.equal(parsed[4].body, 'const value=1;\r\n')
  assert.deepEqual(stream('replaced'), createReader()('replaced'))
})
test('incremental parser reuses sealed blocks, handles corrected tails and never discards an unmatched fence', () => {
  const stream = createReader()
  const initial = 'A\n\nB\n\nC'
  const before = stream(initial)
  const after = stream(initial + 'D')
  assert.equal(before[0], after[0])
  assert.equal(before[1], after[1])
  assert.equal(after[2].body, 'CD')
  assert.deepEqual(stream(initial), createReader()(initial))
  const code = stream(fence + 'js\nalert(1)')
  assert.equal(code[0]?.body, 'alert(1)')
})
test('a table between sentences matches the voice panel and survives incremental streaming',()=>{
  const rows='| 月份 | **销量** |\r\n| :--- | ---: |\r\n| 一月 | 42 |'
  const raw='主要结果\n'+rows+'\n仅含门店。'
  const parsed=createReader()(raw)
  assert.deepEqual(parsed.map(b=>b.kind),['text','table','text'])
  assert.deepEqual(tableRows(parsed[1].body),[['月份','**销量**'],['一月','42']])
  const stream=createReader()
  for(let i=1;i<=raw.length;i++)assert.deepEqual(stream(raw.slice(0,i)),createReader()(raw.slice(0,i)))
  for(const marker of ['```','~~~~']){
    assert.deepEqual(createReader()(marker+'md\n'+rows+'\n'+marker+'\n\n'+rows).map(x=>x.kind),['code','table'])
  }
})

test('tables without outer pipes retain their header as a partial rule becomes a separator', () => {
  const text = '说明\n\n项目 | 结果\n--- | ---:\n速度 | 42'
  for (const streaming of [true, false]) {
    const reader = createReader()
    for (let i = 1; i <= text.length; i++) {
      const prefix = text.slice(0, i)
      const blocks = reader(prefix, streaming)
      assert.deepEqual(blocks, createReader()(prefix, streaming))
      if (streaming && prefix.includes('\n---')) assert.equal(blocks.at(-1)?.kind, 'table')
    }
    assert.deepEqual(reader(text, false).map(b => b.kind), ['text', 'table'])
  }
  const reader = createReader()
  const rule = 'a|b\n---'
  reader(rule, true)
  assert.deepEqual(reader(rule, false).map(b => b.kind), ['text', 'hr'])
  assert.deepEqual(reader(rule + '\n正文', true).map(b => b.kind), ['text', 'hr', 'text'])
})

test('tables handle escaped pipes and fall back cleanly for malformed rows; links accept safe HTTP/HTTPS with parens', () => {
  assert.deepEqual(tableRows('| a | b |\n| --- | :---: |\n| 10 | 20 |'), [
    ['a', 'b'],
    ['10', '20'],
  ])
  assert.equal(tableRows('a|b\n---|---\nbroken'), undefined)
  assert.deepEqual(tableRows('a|b\n---|---\n1\\|2|3'), [
    ['a', 'b'],
    ['1|2', '3'],
  ])
  assert.deepEqual(tableRows('| Type | Desc |\n| --- | --- |\n| `string | number` | union |'), [
    ['Type', 'Desc'],
    ['`string | number`', 'union'],
  ])
  assert.equal(webLink('[x](javascript:alert(1))'), undefined)
  assert.equal(webLink('[x](https://user:secret@example.org/path)'), undefined)
  assert.equal(webLink('[x](file:///example.txt)'), undefined)
  assert.equal(webLink('[Docs](https://example.org/docs)')?.url, 'https://example.org/docs')
  assert.equal(webLink('[Local](http://localhost:3000/api)')?.url, 'http://localhost:3000/api')
  assert.equal(
    webLink('[Wiki](https://en.wikipedia.org/wiki/Rust_(programming_language))')?.url,
    'https://en.wikipedia.org/wiki/Rust_(programming_language)',
  )
  assert.deepEqual(bareWebUrl('https://en.wikipedia.org/wiki/Foo_(bar)。'), {
    url: 'https://en.wikipedia.org/wiki/Foo_(bar)',
    trailing: '。',
  })
  assert.deepEqual(bareWebUrl('https://example.com/path),'), {
    url: 'https://example.com/path',
    trailing: '),',
  })
})

test('fileLink parses file://, sandbox:/, POSIX and Windows links with line ranges and URL encoding', () => {
  const vault = fileLink(
    '[INDEX.md](file:///Users/zmair/Library/Application%20Support/com.zmair.kivio/bots/bot/prompt-master-vault/INDEX.md)',
  )
  assert.deepEqual(vault, {
    label: 'INDEX.md',
    path: '/Users/zmair/Library/Application Support/com.zmair.kivio/bots/bot/prompt-master-vault/INDEX.md',
    displayName: 'INDEX.md',
    isDir: false,
    line: undefined,
    endLine: undefined,
    rawTarget: 'file:///Users/zmair/Library/Application%20Support/com.zmair.kivio/bots/bot/prompt-master-vault/INDEX.md',
  })

  const ranged = fileLink('[**kit.tsx**](file:///tmp/demo/kit.tsx#L10-L24)')
  assert.equal(ranged?.displayName, 'kit.tsx')
  assert.equal(ranged?.path, '/tmp/demo/kit.tsx')
  assert.equal(ranged?.line, 10)
  assert.equal(ranged?.endLine, 24)

  const win = fileLink('[app.ts](file:///C:/Work/app.ts:42:5)')
  assert.equal(win?.path, 'C:/Work/app.ts')
  assert.equal(win?.line, 42)

  const dir = fileLink('[portal/src/](file:///Users/zmair/portal/src/)')
  assert.equal(dir?.isDir, true)
  assert.equal(dir?.displayName, 'portal/src/')

  const sandbox = fileLink('[guide.md](sandbox:/notes/guide.md)')
  assert.equal(sandbox?.path, '/notes/guide.md')

  const spaced = fileLink('[Kivio.ipa](/Users/zmair/ZM database/Kivio (1).ipa)')
  assert.equal(spaced?.path, '/Users/zmair/ZM database/Kivio (1).ipa')
  assert.equal(spaced?.displayName, 'Kivio.ipa')

  const tilde = fileLink('[notes.md](~/Desktop/My Notes.md)')
  assert.equal(tilde?.path, '~/Desktop/My Notes.md')

  // Reject web/script schemes so webLink and fileLink stay strictly disjoint.
  assert.equal(fileLink('[Docs](https://example.org/docs)'), undefined)
  assert.equal(fileLink('[XSS](javascript:alert(1))'), undefined)
})

test('relativePathInRoot maps host paths inside workdir and rejects outside or traversal paths', () => {
  assert.equal(
    relativePathInRoot(
      '/Users/zmair/Library/Application Support/com.zmair.kivio/bots/bot/prompt-master-vault/INDEX.md',
      '/Users/zmair/Library/Application Support/com.zmair.kivio/bots/bot/',
    ),
    'prompt-master-vault/INDEX.md',
  )
  assert.equal(relativePathInRoot('C:/Work/App/src/a.ts', 'c:\\work\\app'), 'src/a.ts')
  assert.equal(relativePathInRoot('/etc/passwd', '/Users/zmair/project'), undefined)
  assert.equal(relativePathInRoot('/Users/zmair/project/../secret', '/Users/zmair/project'), undefined)
})

test('cleanPreviewText strips both complete and truncated file:// markdown links', () => {
  assert.equal(
    cleanPreviewText('已通读本地 [portal/src/](file:///Users/zmair/very/long/path...'),
    '已通读本地 portal/src/',
  )
  assert.equal(
    cleanPreviewText('更新 [INDEX.md](file:///Users/zmair/INDEX.md) 与 **摘要**'),
    '更新 INDEX.md 与 摘要',
  )
})

test('horizontal rules parse identically across streamed prefixes and cold reads', () => {
  const input = ['上一段', '', '---', '', '***', '', '下一段'].join('\n')
  const stream = createReader()
  for (let i = 0; i <= input.length; i++) {
    const prefix = input.slice(0, i)
    assert.deepEqual(stream(prefix), createReader()(prefix))
  }
  assert.deepEqual(
    stream(input).map((b) => b.kind),
    ['text', 'hr', 'hr', 'text'],
  )
})

test('imageLink classifies HTTPS, data URLs, and host image paths while rejecting unsafe schemes', () => {
  assert.deepEqual(imageLink('![Diagram](https://cdn.example.com/a.png)'), {
    alt: 'Diagram',
    src: 'https://cdn.example.com/a.png',
    kind: 'web',
  })
  assert.equal(imageLink('![Inline](data:image/png;base64,iVBORw0KGgo=)')?.kind, 'data')
  assert.deepEqual(imageLink('![Chart](file:///Users/zmair/charts/demo%201.png)'), {
    alt: 'Chart',
    src: 'file:///Users/zmair/charts/demo%201.png',
    kind: 'host',
    path: '/Users/zmair/charts/demo 1.png',
  })
  assert.deepEqual(imageLink('![Shot](sandbox:/out/shot.webp)'), {
    alt: 'Shot',
    src: 'sandbox:/out/shot.webp',
    kind: 'host',
    path: '/out/shot.webp',
  })
  assert.deepEqual(imageLink('![屏幕截图](/Users/zmair/ZM database/Screenshot (1).png)'), {
    alt: '屏幕截图',
    src: '/Users/zmair/ZM database/Screenshot (1).png',
    kind: 'host',
    path: '/Users/zmair/ZM database/Screenshot (1).png',
  })
  assert.equal(imageLink('![Bad](http://insecure.example/a.png)'), undefined)
  assert.equal(imageLink('![XSS](javascript:alert(1))'), undefined)
  assert.equal(imageLink('![Svg](data:text/html;base64,PHNjcmlwdD4=)'), undefined)
})

test('highlightCode tokenizes keywords, comments, strings, numbers and respects size cap', () => {
  assert.equal(formatCodeLanguage('tsx'), 'TSX')
  assert.equal(formatCodeLanguage(''), 'code')
  const tokens = highlightCode('const x = 42 // note\nreturn "ok"', 'ts')
  assert.equal(tokens.map((t) => t.text).join(''), 'const x = 42 // note\nreturn "ok"')
  assert.ok(tokens.some((t) => t.kind === 'keyword' && t.text === 'const'))
  assert.ok(tokens.some((t) => t.kind === 'number' && t.text === '42'))
  assert.ok(tokens.some((t) => t.kind === 'comment' && t.text.includes('// note')))
  assert.ok(tokens.some((t) => t.kind === 'string' && t.text === '"ok"'))

  const huge = 'a'.repeat(20_000)
  const fallback = highlightCode(huge, 'ts')
  assert.deepEqual(fallback, [{ kind: 'plain', text: huge }])
})

test('richMediaUtils decodes UTF-8 base64 HTML, injects Kivio theme bridge, and formats token counts', () => {
  const html = '<div>你好 Kivio ✨</div>'
  const b64 = Buffer.from(html, 'utf8').toString('base64')
  assert.equal(decodeDataUrlText(`data:text/html;charset=utf-8;base64,${b64}`), html)
  assert.equal(decodeDataUrlText('data:text/html,%3Cp%3Ehi%3C%2Fp%3E'), '<p>hi</p>')

  const themed = buildThemedHtml('<div>Hello</div>', light, false, true)
  assert.ok(themed.includes('kivio-mobile-theme'))
  assert.ok(themed.includes('window.sendPrompt='))
  assert.ok(themed.includes('window.kivio=Object.assign'))
  assert.ok(themed.includes("d.kivioHtmlPreview==='prompt'"))
  assert.ok(themed.includes('getBoundingClientRect().height'))
  assert.ok(themed.includes(`--accent:${light.accent}`))
  assert.ok(themed.includes('--chart-1:') && themed.includes('--chart-6:'))
  assert.ok(themed.includes('--warning-foreground:') && themed.includes('--success-foreground:'))

  const fullDoc = buildThemedHtml('<!doctype html><html><head><title>X</title></head><body>Hi</body></html>', night, true, false)
  assert.ok(fullDoc.includes('color-scheme:dark'))
  assert.ok(fullDoc.includes('<title>X</title>'))

  // Ensure <header> is not mistaken for <head>, and $ patterns in attributes stay intact.
  const headerFragment = buildThemedHtml('<header data-price="$100">Top</header><main>Body</main>', light, false, true)
  assert.ok(headerFragment.includes('<header data-price="$100">Top</header>'))
  const htmlNoHead = buildThemedHtml('<html lang="zh-CN" data-ref="$&"><body>Body</body></html>', light, false, true)
  assert.ok(htmlNoHead.includes('<html lang="zh-CN" data-ref="$&"><head>'))

  assert.equal(isImageName('shot.PNG'), true)
  assert.equal(isImageName('blob', 'image/webp'), true)
  assert.equal(isImageName('Clipboard', 'image'), true)
  assert.equal(isImageName('notes.md', 'text/markdown'), false)

  assert.equal(isTextDataUrl('data:text/markdown;base64,IyBoaQ=='), true)
  assert.equal(isTextDataUrl('data:application/json;base64,e30='), true)
  assert.equal(isTextDataUrl('data:application/octet-stream;base64,e30=', 'report.md'), true)
  assert.equal(isTextDataUrl('data:application/pdf;base64,JVBERg==', 'doc.pdf'), false)

  const zh = (z: string) => z
  assert.deepEqual(goalStatusInfo('completed', zh), { label: '已完成', tone: 'success' })
  assert.deepEqual(goalStatusInfo('blocked', zh), { label: '已受阻', tone: 'danger' })
  assert.deepEqual(goalStatusInfo('paused', zh), { label: '已暂停', tone: 'warning' })
  assert.deepEqual(goalStatusInfo('verifying', zh), { label: '验证中', tone: 'accent' })
  assert.deepEqual(goalStatusInfo('cancelled', zh), { label: '已取消', tone: 'muted' })

  assert.equal(formatTokenCount(0), '0')
  assert.equal(formatTokenCount(850), '850')
  assert.equal(formatTokenCount(12_400), '12.4K')
  assert.equal(formatTokenCount(125_000), '125K')
  assert.equal(formatTokenCount(1_500_000), '1.5M')
})

test('MediaLruCache enforces byte and entry limits, refreshes LRU order, and purges by host prefix', () => {
  // maxEntries=3, maxBytes=20 bytes (10 UTF-16 chars), maxItemBytes=12 bytes (6 UTF-16 chars)
  const cache = new MediaLruCache(3, 20, 12)

  // Oversized single entry (>12 bytes = 7 chars = 14 bytes) is rejected without affecting existing entries
  assert.equal(cache.set('h1:big', '1234567'), false)
  assert.equal(cache.size, 0)
  assert.equal(cache.bytes, 0)

  // Insert 2 entries totaling 16 bytes (4 chars + 4 chars = 8 + 8 bytes)
  assert.equal(cache.set('h1:a', 'aaaa'), true)
  assert.equal(cache.set('h2:b', 'bbbb'), true)
  assert.equal(cache.size, 2)
  assert.equal(cache.bytes, 16)

  // Touch h1:a so h2:b becomes least recently used
  assert.equal(cache.get('h1:a'), 'aaaa')

  // Inserting 8 bytes (total 24 > 20) evicts h2:b, keeping h1:a and h1:c
  assert.equal(cache.set('h1:c', 'cccc'), true)
  assert.equal(cache.get('h2:b'), undefined)
  assert.equal(cache.get('h1:a'), 'aaaa')
  assert.equal(cache.get('h1:c'), 'cccc')
  assert.equal(cache.bytes, 16)

  // Updating an existing key adjusts byte accounting cleanly
  assert.equal(cache.set('h1:c', 'cc'), true)
  assert.equal(cache.bytes, 12)

  // Entry count cap (3) evicts LRU even when byte budget has room
  assert.equal(cache.set('h2:d', 'd'), true) // total 14, size 3
  assert.equal(cache.set('h2:e', 'e'), true) // evicts h1:a (LRU), total 8, size 3
  assert.equal(cache.get('h1:a'), undefined)
  assert.equal(cache.size, 3)
  assert.equal(cache.bytes, 8)

  // Host-scoped prefix purge clears only that host's entries
  cache.purge('h1:')
  assert.equal(cache.get('h1:c'), undefined)
  assert.equal(cache.get('h2:d'), 'd')
  assert.equal(cache.get('h2:e'), 'e')
  assert.equal(cache.size, 2)
  assert.equal(cache.bytes, 4)

  // Global purge clears everything
  cache.purge()
  assert.equal(cache.size, 0)
  assert.equal(cache.bytes, 0)
})

test('streamingTableRows pads incomplete streaming rows without falling back to code blocks and artifactLink parses artifact: URIs', () => {
  const fullTable = [
    '| 项目 | 结果 | 阈值 |',
    '| --- | --- | --- |',
    '| 反向隧道 | link-server 运行中 | < 10 |',
    '| SQLite WAL | 4.2 MB | < 64 MB |',
  ].join('\n')

  // Once the separator row has at least one `---`, every character prefix of rows 3 & 4 stays a valid streaming table!
  const sepEnd = fullTable.indexOf('\n| 反向隧道')
  for (let i = sepEnd; i <= fullTable.length; i++) {
    const prefix = fullTable.slice(0, i)
    const rows = streamingTableRows(prefix)
    assert.ok(rows, `expected valid streaming table at prefix length ${i}: ${JSON.stringify(prefix)}`)
    assert.equal(rows[0]?.length, 3)
    assert.ok(rows.every((r) => r.length === 3))
  }

  assert.deepEqual(artifactLink('[inspections.md](artifact:art_b275c8ee3ede43c78c9522ffa4e50ea6)'), {
    label: 'inspections.md',
    artifactId: 'art_b275c8ee3ede43c78c9522ffa4e50ea6',
    rawTarget: 'artifact:art_b275c8ee3ede43c78c9522ffa4e50ea6',
  })
  assert.equal(artifactLink('[Docs](https://example.org/docs)'), undefined)
  assert.equal(
    cleanPreviewText('三项检查均无异常，已静默记录到 [inspections.md](artifact:art_b275c8ee3ede43c78c9522ffa4e50ea6)'),
    '三项检查均无异常，已静默记录到 inspections.md',
  )
})

test('kivio-error-details fence detection, bold nested inline code, and cleanPreviewText table/synthetic stripping', () => {
  assert.equal(isErrorDetailsFence('kivio-error-details'), true)
  assert.equal(isErrorDetailsFence(' KIVIO-ERROR-DETAILS '), true)
  assert.equal(isErrorDetailsFence('typescript'), false)

  assert.deepEqual(parseBoldInlineSegments('`main` 分支'), [
    { kind: 'code', value: 'main' },
    { kind: 'text', value: ' 分支' },
  ])
  assert.deepEqual(parseBoldInlineSegments('(`#5`)'), [
    { kind: 'text', value: '(' },
    { kind: 'code', value: '#5' },
    { kind: 'text', value: ')' },
  ])

  const tableInput = [
    '<!-- internal comment -->',
    '| 检查项 | 状态 |',
    '| --- | --- |',
    '| 反向隧道 | 正常 |',
  ].join('\n')
  assert.equal(cleanPreviewText(tableInput), '检查项 · 状态 反向隧道 · 正常')

  assert.equal(
    cleanPreviewText(
      '<send_user_message_question_reply>[{"question":"继续部署？","answer":"立即执行"}]</send_user_message_question_reply>',
    ),
    '继续部署？ 立即执行',
  )
  assert.equal(
    cleanPreviewText('[静默巡检模式：无异常请回复 NO_CHANGE]\n\n检查 relay 连接数'),
    '检查 relay 连接数',
  )
})

test('streaming reader keeps tables rendered across partial separators and rows without thrashing back to text', () => {
  const doc = [
    '对比结果如下：',
    '| 模型 | 速度 | 价格 |',
    '| :--- | :---: | ---: |',
    '| GPT-5 | 快 | $5 |',
    '| Claude | 中 | $10 |',
  ].join('\n')
  const reader = createReader()
  const sepReadyAt = doc.indexOf('| :---') + '| :---'.length
  for (let i = sepReadyAt; i <= doc.length; i++) {
    const prefix = doc.slice(0, i)
    const blocks = reader(prefix, true)
    assert.equal(
      blocks.at(-1)?.kind,
      'table',
      `expected table block at streaming prefix ${JSON.stringify(prefix)}`,
    )
    const rows = streamingTableRows(blocks.at(-1)!.body)
    assert.ok(rows && rows[0]?.length === 3, `expected 3-column streaming rows at ${i}`)
  }
  // Settling from streaming=true to streaming=false keeps the exact parsed table and alignments
  const settled = reader(doc, false)
  assert.deepEqual(settled.map((b) => b.kind), ['text', 'table'])
  assert.deepEqual(tableAlignments(settled[1]!.body), ['left', 'center', 'right'])
  assert.deepEqual(tableRows('| A | B |\n|--|--|\n| 1 | 2 |'), [
    ['A', 'B'],
    ['1', '2'],
  ])
})

test('block math, GitHub alerts, quote boundaries, backslash unescaping, and LaTeX formatting work across streaming prefixes', () => {
  const doc = [
    '先看结论：',
    '> [!WARNING]',
    '> 注意 `\\$100` 的转义与边界。',
    '紧接正文',
    '$$',
    'E = mc^2 + \\frac{\\alpha}{\\beta}',
    '$$',
    '\\[ x_i \\leq \\infty \\]',
    '结束。',
  ].join('\n')

  const reader = createReader()
  for (let i = 0; i <= doc.length; i++) {
    const prefix = doc.slice(0, i)
    assert.deepEqual(reader(prefix), createReader()(prefix))
  }
  const parsed = reader(doc)
  assert.deepEqual(
    parsed.map((b) => b.kind),
    ['text', 'quote', 'text', 'math', 'math', 'text'],
  )
  assert.deepEqual(parseQuoteAlert(parsed[1]!.body), {
    kind: 'warning',
    body: '注意 `\\$100` 的转义与边界。',
  })
  assert.equal(unescapeMarkdownText('价格 \\$100，支持 \\*转义\\*'), '价格 $100，支持 *转义*')

  assert.equal(formatLatexMath('E = mc^2', true), 'E = mc²')
  assert.equal(formatLatexMath('\\frac{\\alpha + 1}{\\beta}', true), '(α + 1)/β')
  assert.equal(formatLatexMath('\\sum_{i=1}^{n} x_i \\leq \\infty', true), '∑ᵢ₌₁ⁿ xᵢ ≤ ∞')
  assert.equal(formatLatexMath('\\frac{1}{2} \\times \\sqrt{x}'), '½ × √x')

  assert.equal(looksLikeInlineDollarMath('x^2 + y^2'), true)
  assert.equal(looksLikeInlineDollarMath('\\alpha + \\beta'), true)
  assert.equal(looksLikeInlineDollarMath('100'), false)
  assert.equal(looksLikeInlineDollarMath('5 and '), false)

  // Streaming uncached highlightCode still produces identical tokens without polluting LRU
  const uncached = highlightCode('const a = 1', 'ts', { cache: false })
  assert.equal(uncached.map((t) => t.text).join(''), 'const a = 1')
})
