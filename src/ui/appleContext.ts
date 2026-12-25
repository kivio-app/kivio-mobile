export function bytes(raw: string) {
  return encodeURIComponent(
    raw.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�'),
  ).replace(/%../g, 'x').length
}
export function fitScalars(value: string, budget: number, fromEnd = false) {
  const chars = fromEnd ? [...value].reverse() : value
  let text = ''
  for (const ch of chars) {
    budget -= ch.length === 2 ? 4 : ch.charCodeAt(0) < 128 ? 1 : ch.charCodeAt(0) < 2048 ? 2 : 3
    if (budget < 0) break
    text += ch
  }
  return fromEnd ? [...text].reverse().join('') : text
}

// Match whole identifiers and adjacent CJK characters, with less weight
// for terms shared by many exchanges. Never move an old fact past a correction.
function contextScores(query: string, prior: readonly string[]) {
  const terms = (value: string) => {
    const words = new Set<string>()
    const eastern = /[\u3040-\u30ff\u3400-\u9fff\u{20000}-\u{323af}]+/gu
    const normalized = value.normalize('NFKC').toLowerCase().replace(eastern, ' $& ')
    for (const token of normalized.match(/[\p{L}\p{N}_-]+/gu) ?? []) {
      if (token.length < 2) continue
      words.add(token)
      if (/[\u3040-\u30ff\u3400-\u9fff\u{20000}-\u{323af}]/u.test(token)) {
        const chars = [...token]
        for (let i = 1; i < chars.length; i++) words.add(chars[i - 1] + chars[i])
      }
    }
    return words
  }
  const wanted = terms(query)
  if (!wanted.size) return prior.map(() => 0)
  const frequencies = new Map<string, number>()
  const hits = prior.map((text) => {
    const matches = [...terms(text)].filter((key) => wanted.has(key))
    for (const key of matches) frequencies.set(key, (frequencies.get(key) ?? 0) + 1)
    return matches
  })
  return hits.map(keys => keys.reduce((sum, key) => sum + Math.log1p(prior.length / frequencies.get(key)!), 0))
}

export function relatedExchange(query: string, prior: readonly string[]) {
  let best = -1, score = 0
  contextScores(query, prior).forEach((rank, index) => {
    if (rank > 0 && rank >= score) { best = index; score = rank }
  })
  return best
}

// Keep short entries whole. A pasted note may have no line breaks, so index
// long paragraphs in smaller passages too. Never cut a Unicode scalar.
function memoryPassages(lines: string[], limit: number) {
  const passages: { line: number; text: string }[] = []
  for (const [line, body] of lines.entries()) {
    let start = 0
    while (start < body.length) {
      // Bound the slice too, so a long pasted paragraph stays linear.
      const part = fitScalars(body.slice(start, start + limit + 1), limit)
      let end = start + part.length
      if (end < body.length) {
        for (let i = part.length - 1; i >= part.length / 2; i--) {
          if (!/[。！？!?]/u.test(part[i]) && !(part[i] === '.' && /\s/u.test(part[i + 1]))) continue
          end = start + i + 1
          break
        }
      }
      passages.push({ line, text: body.slice(start, end) })
      start = end
    }
  }
  return passages
}

// Rank locally, preserve the original order and leave room for corrections.
// The model decides whether any of the notes apply.
export function memoryExcerpt(value: string, budget: number, question: string) {
  if (value.length <= budget && bytes(value) <= budget) return value
  const lines = value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  if (budget >= 96) {
    const parts = memoryPassages(lines, Math.floor(budget / 6) - 5)
    // Rank on complete words even when the byte budget cuts a name. The
    // overlap is for matching only, never inserted into the answer twice.
    const labels = parts.map(({ line, text }, i) => {
      const prev = parts[i - 1], next = parts[i + 1]
      const left = prev?.line === line && /^[\p{L}\p{N}_-]/u.test(text)
        ? prev.text.slice(-48).match(/(?:[\p{Script=Latin}\p{N}_-]+|\p{L})$/u)?.[0] : ''
      const right = next?.line === line && /[\p{L}\p{N}_-]$/u.test(text)
        ? next.text.slice(0, 48).match(/^(?:[\p{Script=Latin}\p{N}_-]+|\p{L})/u)?.[0] : ''
      return (left ?? '') + text + (right ?? '')
    })
    const ranked = contextScores(question, labels).map((score, i) => ({ i, score }))
      .sort((a, b) => b.score - a.score || b.i - a.i)
    const selected = new Set<number>()
    let left = budget
    const gap = '\n…\n'
    const take = (i: number) => {
      if (!parts[i] || selected.has(i) || left < 6) return
      const length = bytes(parts[i].text) + 5
      if (length > left) return
      left -= length
      selected.add(i)
    }
    const last = parts.length - 1
    take(last)
    if (lines.length === 1) take(0)
    // Keep context across a passage boundary, including a value immediately
    // after a matched label and the beginning of a split final sentence.
    if (last > 0 && parts[last - 1].line === parts[last].line) take(last - 1)
    for (const { i, score } of ranked) if (score) take(i)
    for (const { i, score } of ranked) {
      if (!score) break
      for (const j of [i + 1, i - 1]) if (parts[j]?.line === parts[i].line) take(j)
    }
    for (const { i } of ranked) take(i)
    let prior = -1, text = ''
    for (const i of [...selected].sort((a, b) => a - b)) {
      if (i > prior + 1) text += gap
      else if (prior >= 0 && parts[i].line !== parts[prior].line) text += '\n'
      text += parts[i].text
      prior = i
    }
    return text.trim()
  }
  // With very little space even a single sentence may not fit.
  if (budget < 11) return fitScalars(value, budget)
  const head = fitScalars(value, Math.floor((budget - 5) / 2))
  return head + '\n…\n' + fitScalars(value, budget - bytes(head) - 5, true)
}
