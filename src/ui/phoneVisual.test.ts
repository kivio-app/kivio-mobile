import assert from 'node:assert/strict'
import test from 'node:test'
import { metricWidths, proseWidths, tableLayout, tableMetrics } from './tableMetrics'
import tables from '../../modules/kivio-agent/android/src/test/resources/table-metrics.json'
import { present, amountFor, chartFocus, chartValue, decodeVisual, scaleFor, tableValues, receipts, sourceHost, incompleteTask, messageOutcome, canRetryTask } from './phoneVisual'
import { chartFit, trendCells, trendRange } from './chartLayout'
import {
  builtins,
  enabledSkills,
  emptyBook,
  learned,
  dropSkill,
  skillDraft,
  toggleSkill,
  updateSkill,
  skillMarkdown,
} from './phoneSkills'

test('wake receipts preserve the actual source order and do not turn a review into a file read', () => {
  for (const kinds of [
    ['screen_system'],
    ['screen_system', 'screen_vision'],
    ['screen_ocr'],
    ['screen_system', 'screen_fallback', 'screen_ocr'],
  ]) {
    const turn = {
      prompt: 'Translate this menu',
      activity: kinds.map(kind => ({ kind, state: 'done' as const })),
      calls: ['read_document'],
    }
    const result = receipts(turn)
    assert.deepEqual(result.map(event => event.kind), [...kinds, 'review'])
    assert.equal(incompleteTask(turn, result), false)
  }
  const denied = { prompt: 'Read this', activity: [{ kind: 'screen_read', state: 'failed' as const }] }
  assert.equal(incompleteTask(denied, receipts(denied)), true)
  assert.deepEqual(receipts(denied).map(event => event.kind), ['screen_read'])
})

test('fit short prose to the actual phone pane, without crushing numeric or large-text content',()=>{
  const fit=proseWidths([92,220,220],384,1)!
  assert.equal(fit.reduce((a,b)=>a+b),384)
  assert.ok(fit[0]>=80 && fit[1]>fit[0] && Math.abs(fit[1]-fit[2])<=1)
  assert.equal(proseWidths([92,220,220],275,1.4),undefined)
  assert.equal(proseWidths([92,92],300,1),undefined)
  assert.equal(proseWidths([120,140,100,130,170],360,1),undefined)
})

test('wrap a long label before hiding the data button, never squeeze a measured number', () => {
  assert.deepEqual(metricWidths([220, 137, 61], 292, 1), [94, 137, 61])
  assert.deepEqual(metricWidths([220, 117], 306, 1), [189, 117])
  assert.deepEqual(metricWidths([220, 137, 73], 278, 1), [80, 131, 67])
  assert.deepEqual(metricWidths([220, 137, 61], 292, 1.5), [155, 137, 61])
  assert.deepEqual(metricWidths([220, 186, 61], 292, 1), [106, 186, 61])
  assert.equal(metricWidths([220, 186, 61], 292, 1.5), undefined)
  assert.equal(metricWidths([92, 116], 302, 1), undefined)
  assert.equal(metricWidths([220, 80, 80, 80, 80], 432, 1), undefined)
})

test('chat and compact assistant accept exactly the same numeric columns', () => {
  for (const { rows, metrics, series = 'bar' } of tables) {
    const original = JSON.stringify(rows)
    const columns = Array.from(tableMetrics(rows), ([idx, series]) => [
      idx,
      series.unit,
      series.items.map((i) => i.value),
    ])
    assert.deepEqual(columns, metrics)
    for (const values of tableMetrics(rows).values()) {
      assert.equal(values.type, series)
      if (series === 'line') assert.equal(chartFocus(values), values.items.length - 1)
    }
    assert.equal(original, JSON.stringify(rows))
  }
})

test('currency signs, percentage points and one-cent differences survive display and copy', () => {
  const chart = {
    type: 'line' as const, title: '收益', unit: '¥',
    items: [10000000.01, 10000000.02, -5, -4.9, 0, 0.00000001].map((value, i) => ({ label: String(i), value })),
  }
  const rows = tableValues(chart)
  assert.deepEqual(rows.map(item => chartValue(item.change, chart.unit)),
    ['—', '+¥0.01', '-¥10000005.02', '+¥0.1', '+¥4.9', '+¥0.00000001'])
  assert.equal(chartValue(-5, '$'), '-$5')
  assert.equal(chartValue(17.5, '%'), '17.5%')
  assert.equal(chartValue('+2.5', 'pp'), '+2.5 pp')
  assert.equal(chartValue(8.5, '元/杯'), '8.5 元/杯')
  assert.ok(present(rich(chart)).plain.includes('2  -¥5'))
  assert.equal(chartFocus({ ...chart, type: 'bar' }), 1)
  assert.equal(chartFocus(chart), 5)
})

test('narrow panes and large text preserve long values, ordered points and categories', () => {
  const chart = {
    type: 'line' as const, title: 'Rate', unit: '%',
    items: [{ label: '1月', value: 98.6 }, { label: '2月', value: 98.7 }],
  }
  const changes = tableValues(chart).map(item => item.change)
  assert.deepEqual(chartFit(chart, changes, 305, 1, '表格'), { stack: false, wrapBars: false, wrapHeader: false })
  assert.equal(chartFit(chart, changes, 248, 1.65, 'Line chart').stack, true)
  const long = { ...chart, unit: '件/小时', items: [{ label: '大规模实际使用量', value: -123456789.23 }, chart.items[1]] }
  assert.deepEqual(chartFit(long, changes, 232, 1.5, '趋势图'), { stack: true, wrapBars: true, wrapHeader: true })
  const fine = trendRange(chart.items)
  assert.deepEqual(fine, { low: 98.6, high: 98.7, zero: undefined, points: [0, 1] })
  assert.deepEqual(trendRange(data.items).points, [0, 1 / 3, 1])
  assert.equal(trendRange(data.items).zero, 1 / 3)
  assert.deepEqual(trendRange(data.items.map(x => ({ ...x, value: 0 }))).points, [0.5, 0.5, 0.5])
  for (const width of [164, 244, 350, 714]) {
    for (let count = 2; count <= 10; count++) {
      const cells = trendCells(width, count)
      assert.ok(Math.abs(cells.reduce((sum, p) => sum + p.width, 0) - width) < 1e-6)
      cells.forEach((p, i) => {
        assert.ok(p.left < p.x && p.left + p.width > p.x)
        if (i) assert.ok(Math.abs(p.left - (p.x + cells[i - 1].x) / 2) < 1e-6)
      })
    }
  }
})

test('four mobile sales columns share a narrow viewport and scale without discarding units', () => {
  const rows = [
    ['门店', '销量（杯）', '收入 (元)', '均价（元/杯）'],
    ['湖畔店', '52', '936', '18'],
    ['山前店', '41', '1025', '25'],
    ['车站店', '60', '960', '16'],
  ]
  const { compact, columns } = tableLayout(rows, 1)
  assert.equal(compact, true)
  assert.deepEqual(
    columns.map((c) => c.width),
    [66, 70, 70, 70],
  )
  assert.deepEqual(
    columns.map((c) => c.detail),
    ['', '杯', '元', '元/杯'],
  )
  assert.equal(
    tableLayout(rows, 1.5).columns.every((c, i) => c.width > columns[i].width),
    true,
  )
  assert.equal(tableMetrics(rows).get(3)?.title, '均价（元/杯）')
  assert.equal(
    tableLayout(
      [
        ['字段', '备注', '说明'],
        ['A', 'X', 'B'],
      ],
      1,
    ).compact,
    false,
  )
})

const data = {
  title: '样本',
  type: 'bar',
  unit: 'kg',
  items: [
    { label: 'A', value: -4 },
    { label: 'B', value: 0 },
    { label: 'C', value: 8 },
  ],
}
const rich = (v: unknown) => '说明\n\n```kivio\n' + JSON.stringify(v) + '\n```'
test('only supported presentation types can draw a card', () => {
  for (const type of ['bar', 'line']) {
    const view = present(rich({ ...data, type }))
    assert.equal(view.visual?.type, type)
    assert.equal(view.body, '说明')
    assert.match(view.plain, /A  -4kg/)
    assert.doesNotMatch(view.plain, /kivio/)
  }
  const { zero, points } = scaleFor(data.items)
  assert.equal(zero, 1 / 3)
  assert.deepEqual(points, [0, 1 / 3, 1])
  assert.deepEqual(
    scaleFor([
      { label: 'a', value: 0 },
      { label: 'b', value: 0 },
    ]).points,
    [0, 0],
  )
  for (const type of ['checklist', 'timeline']) {
    const sequence = { type, title: '步骤', items: [{ label: '今早', detail: '开始' }, { label: '今天' }] }
    assert.match(present(rich(sequence)).plain, /开始/)
    assert.equal(present(rich(sequence)).visual?.type, type)
    const plain = present(rich(sequence), false, [1]).plain
    if (type === 'checklist') assert.match(plain, /☐ 今早  开始\n☑ 今天/)
    else assert.doesNotMatch(plain, /☐|☑/)
  }
})
test('compact card rows stream locally and preserve accompanying paragraphs', () => {
  const compact = rich({ ...data, items: data.items.map((i) => [i.label, i.value]) })
  const message = compact + '\n\n下一段'
  assert.deepEqual(present(message, true).visual, data)
  assert.equal(present(message).suffix, '下一段')
  assert.deepEqual(present(compact.slice(0, -4), true).visual, data)
  assert.equal(present(message + '\n' + compact).visual, undefined)
  const task = present(
    rich({ type: 'checklist', title: '清单', items: [['牛奶', '两盒'], ['苹果']] }),
    false,
    [1],
  )
  assert.match(task.plain, /☑ 苹果/)
  assert.equal(
    present(
      rich({
        ...data,
        items: [
          ['牛奶', 3, 7],
          ['面包', 5],
        ],
      }),
    ).visual,
    undefined,
  )
})
test('a recipe uses original amounts, persistent portions, plain sharing and bounded input', () => {
  const recipe = {
    type: 'recipe',
    title: '贝果',
    base: 3,
    count: 7,
    items: [
      ['面粉', 225, '克'],
      ['酵母', 2, '克'],
    ],
  }
  const raw = rich(recipe)
  assert.equal(present(raw).visual?.type, 'recipe')
  assert.match(present(raw).plain, /525 克/)
  assert.match(present(raw).plain, /≈4.667 克/)
  assert.match(present(raw, false, [], 6).plain, /450 克/)
  assert.equal(amountFor(0.001, 99, 1), '＜0.001')
  for (const n of [1, 2, 3, 7, 13, 99]) assert.equal(amountFor(0.975, n, n), '0.975')
  for (const patch of [
    { base: 0 },
    { count: 100 },
    { count: 1.1 },
    { unit: 'www.x' },
    { view: 'table' },
    {
      items: [
        ['粉', '2+3', '克'],
        ['酵母', 3, '克'],
      ],
    },
    {
      items: [
        ['粉', 1.0001, '克'],
        ['盐', 2, '克'],
      ],
    },
  ])
    assert.equal(present(rich({ ...recipe, ...patch })).visual, undefined)
})
test('bad model output is always readable and cannot become an action', () => {
  for (const bad of [
    { ...data, type: 'action' },
    { ...data, command: 'erase' },
    { ...data, items: data.items.slice(0, 1) },
    { ...data, items: Array(11).fill(data.items[0]) },
    { ...data, title: '<script>' },
    { ...data, title: 'http://outside/' },
    { ...data, items: [...data.items, { label: 'D', value: '1' }] },
    { ...data, items: [data.items[0], data.items[0]] },
    null,
  ]) {
    assert.deepEqual(present(rich(bad)), { plain: rich(bad), body: rich(bad) })
  }
  assert.equal(
    decodeVisual('{"type":"bar","title":"a","items":[{"label":"A","value":1e400},{"label":"B","value":2}]}'),
    undefined,
  )
  assert.equal(present(rich(data) + '\nmore').suffix, 'more')
  assert.equal(present('```md\n' + rich(data)).visual, undefined)
  const raw = rich(data).slice(0, -3)
  assert.equal(present(raw, true).body, '说明')
  assert.deepEqual(present(raw, false).visual, data)
  assert.match(present(rich(data) + '\n\n未获取 · A').plain, /未获取/)
  const extra = present(rich(data) + '\n\n未获取 · A')
  assert.equal(extra.body, '说明')
  assert.equal(extra.suffix, '未获取 · A')
})
test('tool receipts use native events, coalesce only identical adjacent operations', () => {
  assert.deepEqual(receipts({ prompt: 'hi', text: rich({ kind: 'open', state: 'done' }) }), [])
  const events = receipts({
    prompt: 'x',
    activity: [
      { kind: 'tap', state: 'sent', target: 'A' },
      { kind: 'tap', state: 'sent', target: 'A' },
      { kind: 'tap', state: 'sent', target: 'B' },
      { kind: 'status', state: 'done' },
    ],
    calls: ['phone_status', 'draft_file'],
  })
  assert.equal(events.length, 4)
  assert.equal(events[0].count, 2)
  assert.equal(events.at(-1)?.state, 'ready')
  assert.equal(sourceHost('https://example.com/test'), 'example.com')
  for (const url of [
    'javascript:1',
    'intent://a',
    'https://me:a@example.com',
    'https://example.com\\@a',
    'http://q',
  ])
    assert.equal(sourceHost(url), '')
})
test('a verified recovery preserves failed attempts without treating them as the final result', () => {
  const final = { prompt: 'lookup', reported: true, completed: true }
  const attempts = [{ kind: 'search', state: 'empty' as const }, { kind: 'search', state: 'done' as const }]
  const done = { app: 'Web', goal: 'Lookup', state: 'done' as const }
  assert.equal(incompleteTask({ ...final, checklist: [done, { ...done, app: 'X' }] }, attempts), false)
  assert.equal(incompleteTask({ ...final, checklist: [done, { ...done, app: 'X', state: 'pending' }] }, attempts), true)
  assert.equal(incompleteTask({ ...final, completed: false }, attempts), true)
  assert.equal(incompleteTask({ ...final, error: 'stopped' }, attempts), true)
  assert.equal(incompleteTask({ prompt: 'lookup' }, attempts), true)
  assert.equal(attempts[0].state, 'empty')
})
test('image review and generation have their own pending status without pretending the task is done', () => {
  const art = { status: 'review' as const, ticket: 'ticket', profile: 'images', model: 'image-test',
    provider: 'Example', prompt: 'a square', size: '1024x1024', count: 1 }
  const turn = { prompt: 'draw', privateResult: true, receipt: true, completed: false, art,
    activity: [{ kind: 'plan', state: 'done' as const }] }
  const trace = receipts(turn)
  assert.equal(incompleteTask(turn, trace), false)
  assert.deepEqual(trace.map(e => e.kind), ['plan'])
  assert.equal(turn.completed, false)
  assert.equal(turn.art.ticket, 'ticket')
  assert.equal(incompleteTask({ ...turn, art: { ...art, status: 'running', ticket: undefined } }, trace), false)
  assert.equal(incompleteTask({ ...turn, art: { ...art, ticket: '' } }, trace), true)
  for (const status of ['failed', 'cancelled', 'partial'] as const)
    assert.equal(incompleteTask({ ...turn, art: { ...art, status, ticket: undefined } }, trace), true)
  assert.equal(incompleteTask({ ...turn, error: 'stopped' }, trace), true)
  assert.equal(incompleteTask(turn, [{ kind: 'search', state: 'failed' }]), true)
  assert.equal(incompleteTask({ ...turn, reported: true }, trace), true)
  assert.equal(incompleteTask({ ...turn, task: 'other' }, trace), true)
  assert.equal(incompleteTask({ ...turn, checklist: [{ app: 'Web', goal: 'lookup', state: 'pending' }] }, trace), true)
})
test('unconfirmed sends and failures have distinct outcomes and never replay a stale retry', () => {
  const base = { prompt: 'send', retryTask: true, reported: true, completed: false }
  assert.equal(canRetryTask(base), true) // Display setup failed before the app could be opened.
  assert.equal(messageOutcome({ ...base, text: '发送失败' }), undefined)
  for (const outcome of ['unverified', 'failed'] as const) {
    const result = { ...base, messageOutcome: outcome }
    assert.equal(messageOutcome(result), outcome)
    assert.equal(messageOutcome({ ...result, reported: false }), undefined)
    assert.equal(messageOutcome({ ...result, completed: true }), undefined)
    assert.equal(incompleteTask(result, []), true)
    assert.equal(canRetryTask(result), false)
  }
  const draft = { kind: 'compose_text', state: 'failed' as const }
  const tap = { kind: 'submit_text', state: 'sent' as const }
  const verified = { kind: 'message_verified', state: 'done' as const }
  for (const event of [draft, tap, verified]) assert.equal(canRetryTask({ ...base, activity: [event] }), false)
  assert.equal(messageOutcome({ ...base, activity: [draft] }), undefined)
  assert.equal(messageOutcome({ ...base, activity: [tap] }), 'unverified')
  assert.equal(messageOutcome({ ...base, activity: [tap, verified] }), undefined)
  assert.equal(canRetryTask({ ...base, activity: [{ kind: 'open', state: 'failed' }] }), true)
})
test('contact lookup collapses native substeps while keeping submission and receipt separate', () => {
  const events = receipts({
    prompt: 'message',
    activity: ['find_contact', 'find_contact', 'open_chat', 'open_chat', 'compose_text', 'submit_text', 'submit_text', 'receipt']
      .map(kind => ({ kind, state: 'done' as const, target: 'QQ' })),
  })
  assert.deepEqual(events.map(e => [e.kind, e.count ?? 1]), [
    ['find_contact', 2],
    ['open_chat', 2],
    ['compose_text', 1],
    ['submit_text', 1],
    ['submit_text', 1],
    ['receipt', 1],
  ])
})
test('shared skill menu supports disable, private drafts, default habits, opt-out and deletion', () => {
  const clean = emptyBook('bot-a')
  assert.ok(builtins.length >= 11)
  assert.equal(enabledSkills(toggleSkill(clean, 'numbers')).length, builtins.length - 1)
  const path = ['files.downloads', 'files.inspect']
  const one = skillDraft(path)!
  assert.match(one.instructions, /文件列表/)
  assert.match(skillDraft(['storage'])!.starter, /还剩多少/)
  assert.match(skillMarkdown(one), /---\nname: mine-/)
  assert.equal(skillDraft(['unknown']), undefined)
  assert.equal(updateSkill(clean, one).custom.length, 1)
  assert.equal(clean.remember && clean.auto, true)
  const paused = { ...clean, remember: false, auto: false }
  assert.equal(learned(paused, path), paused)
  const first = learned(clean, path)
  const manual = updateSkill(first, one)
  assert.equal(skillDraft(path, manual)?.id, one.id)
  assert.equal(learned(manual, path).custom.length, 1)
  assert.equal(learned(dropSkill(manual, one.id), path).custom.length, 0)
  assert.throws(() => updateSkill(manual, skillDraft(path)!))
  const second = learned(first, path)
  assert.equal(first.custom.length, 0)
  assert.equal(second.custom.length, 1)
  const del = dropSkill(second, second.custom[0].id)
  assert.equal(learned(del, path).custom.length, 0)
  assert.equal(learned(del, ['secret']), del)
  assert.equal(clean.custom.length, 0)
  assert.equal(learned({ ...first, auto: false }, path).custom.length, 0)
})
test('sales tables keep ordered changes and never compare unrelated categories', () => {
  const input = {
    type: 'line',
    title: '单月销量',
    axis: '月份',
    metric: '销量',
    view: 'table',
    unit: '杯',
    items: [18, 25, 23, 31].map((value, i) => ({ label: String(i + 1) + '月', value })),
  }
  const card = decodeVisual(JSON.stringify(input))
  assert.deepEqual(input, card)
  assert.ok(card?.type === 'line')
  assert.deepEqual(
    tableValues(card).map((x) => x.change),
    ['—', '+7', '-2', '+8'],
  )
  assert.equal(tableValues(card).filter((x) => x.peak)[0].label, '4月')
  assert.ok(tableValues({ ...card, type: 'bar' }).every((x) => x.change === '—'))
  assert.equal(decodeVisual(JSON.stringify({ ...input, view: 'html' })), undefined)
  assert.equal(decodeVisual(JSON.stringify({ ...input, metric: 'https://wrong.example' })), undefined)
})
