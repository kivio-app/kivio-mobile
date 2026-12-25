// Visual spacing only. Each piece is an exact slice of a single, already
// parsed paragraph. Never feed the pieces back through the Markdown reader.
const pairs: Record<string, string> = {
  '（': '）', '(': ')', '【': '】', '[': ']', '《': '》',
  '“': '”', '‘': '’', '「': '」', '『': '』', '"': '"',
}

export function replyParagraphs(text: string): string[] | undefined {
  // Keep deliberate line breaks, links, code, formulae and other markup
  // intact. Numbered citations and local **emphasis** are safe to retain.
  if (text.length < 160 || !/[；。！？]/.test(text) || !/[\u3400-\u9fff]/.test(text) ||
      /[\r\n]|^(?: {4}|\s*(?:[+•-]|\d+[.)])\s)/.test(text)) return

  // Stop at the first complex inline construct. A link arriving at the end
  // of a streaming answer must not undo the groups already above it.
  const markup = text.search(/[\t\x60$\\|<>{}~]|__|:\/\/|www\.|\]\(/i)
  const until = markup < 0 ? text.length : markup

  let start = 0, strong = false
  const closing: string[] = []
  const pieces: string[] = []
  // Work left to right so appending more prose cannot rebalance earlier
  // groups. Keep a short tail together and bound native Text node count.
  for (let i = 0; i < until && pieces.length < 31; i++) {
    const char = text[i]
    if (char === '*') {
      if (text[i + 1] !== '*') break
      strong = !strong
      i++
      continue
    }
    if (strong) continue
    if (char === closing.at(-1)) {
      closing.pop()
      continue
    }
    if (pairs[char]) {
      closing.push(pairs[char])
      continue
    }
    if (closing.length || !/[；。！？]/.test(char)) continue
    if (i + 1 - start < (char === '；' ? 28 : 56)) continue
    let end = i + 1
    while (text[end] === ' ' || text[end] === '　') end++
    if (text.length - end < 24) break
    // Prefer the end of a sentence if only one short clause remains.
    if (char === '；' && /^[^；。！？]{1,20}[。！？]/.test(text.slice(end, end + 21))) continue
    // Do not strand closing punctuation or the phone's source markers.
    if (/[；。！？，、…）”’」』】》)（(\[\u2060-\u2063\u200b]/.test(text[end])) continue
    pieces.push(text.slice(start, end))
    start = end
  }
  if (!pieces.length) return
  pieces.push(text.slice(start))
  return pieces
}
