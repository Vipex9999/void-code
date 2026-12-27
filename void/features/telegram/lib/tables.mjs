// Markdown tables in an answer: where they are and what stands in them. No imports; render.mjs shows them in the text,
// runfacts.mjs takes the one that goes into the picture.

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const DIVIDER = /^:?-+:?$/

/** The cells of one table row; `\|` is a bar inside a cell. */
function cellsOf(line) {
  const cells = ['']
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\' && line[i + 1] === '|') cells[cells.length - 1] += line[++i]
    else if (line[i] === '|') cells.push('')
    else cells[cells.length - 1] += line[i]
  }
  const trimmed = cells.map(c => c.trim())
  if (trimmed.length > 1 && trimmed[0] === '') trimmed.shift()
  if (trimmed.length > 1 && trimmed.at(-1) === '') trimmed.pop()
  return trimmed
}

/**
 * The tables of a text outside of code blocks and quotes, in order.
 * @param {string[]} lines
 * @returns {{ start: number, end: number, header: string[], rows: string[][] }[]}  lines start (header) up to, not
 *   including, end; line start + 1 is the divider. The cells are Markdown.
 */
export function tablesOf(lines) {
  const found = []
  let fence = null
  for (let i = 0; i < lines.length; i++) {
    const f = FENCE.exec(lines[i])
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = null
      continue
    }
    if (f) {
      fence = f[1]
      continue
    }
    const next = lines[i + 1]
    if (next === undefined || !lines[i].includes('|') || !next.includes('-') || /^(?: {4}|\t| *>)/.test(lines[i])) continue
    const header = cellsOf(lines[i].trim())
    const divider = cellsOf(next.trim())
    if (divider.length !== header.length || !divider.every(c => DIVIDER.test(c)) || (header.length === 1 && !next.includes('|'))) continue
    let end = i + 2
    while (end < lines.length && lines[end].trim() && lines[end].includes('|') && !FENCE.test(lines[end])) end++
    found.push({ start: i, end, header, rows: lines.slice(i + 2, end).map(line => cellsOf(line.trim())) })
    i = end - 1
  }
  return found
}

/** A Markdown text without its tables, for the words under a picture that shows them. */
export function withoutTables(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n')
  for (const { start, end } of tablesOf(lines).reverse()) lines.splice(start, end - start)
  return lines.join('\n')
}

/**
 * How the lines of a table read in a message: `Seebox | 12 € | 50 GB`, without the outer bars and the divider.
 * @param {string[]} lines
 * @returns {Map<number, string|null>}  line number → its text (cells still Markdown), null for a line to leave out
 */
export function tableLines(lines) {
  const out = new Map()
  for (const { start, header, rows } of tablesOf(lines)) {
    out.set(start, header.join(' | '))
    out.set(start + 1, null)
    rows.forEach((cells, k) => out.set(start + 2 + k, cells.join(' | ')))
  }
  return out
}
