// What computer use measures about itself: one line of JSON per tool call in <data>/metrics.jsonl, read by
// tools/computer-use-timing.mjs. Times, sizes, tool names and the kind of an error, never what was typed or seen:
// no texts, app names, window titles, paths or thread ids. The file stays on this PC, is sent nowhere and never
// grows beyond 1 MB (the oldest lines go). Writing it must never get in the way of computer use: it happens beside
// the call, and a write that fails (disk full, file locked) is dropped.
import fs from 'node:fs'

export const MAX_BYTES = 1_000_000

/** The highest takeover number in the file, so numbers go on after a restart. */
function lastTake(file) {
  let highest = 0
  try {
    for (const match of fs.readFileSync(file, 'utf8').matchAll(/"take":(\d+)/g)) highest = Math.max(highest, Number(match[1]))
  } catch {}
  return highest
}

/** The newest whole lines that fit into `bytes`. */
function newest(content, bytes) {
  const lines = content.split('\n').filter(Boolean)
  let size = 0
  let from = lines.length
  while (from > 0 && size + Buffer.byteLength(lines[from - 1]) + 1 <= bytes) size += Buffer.byteLength(lines[--from]) + 1
  return lines.slice(from).map(line => `${line}\n`).join('')
}

export function createMetrics({ file, maxBytes = MAX_BYTES }) {
  let chain = Promise.resolve()
  let broken = false

  async function write(line) {
    const size = await fs.promises.stat(file).then(stat => stat.size, () => 0)
    // After a write that failed, a half line may be at the end: start on a new one.
    const text = `${broken ? '\n' : ''}${line}\n`
    if (size + Buffer.byteLength(text) <= maxBytes) await fs.promises.appendFile(file, text, { mode: 0o600 })
    // Full: the newer half stays, so the file is not rewritten on every call.
    else await fs.promises.writeFile(file, `${newest(await fs.promises.readFile(file, 'utf8'), maxBytes / 2)}${line}\n`, { mode: 0o600 })
    broken = false
  }

  return {
    /** Read anew each time: another server may have written meanwhile. */
    get lastTake() {
      return lastTake(file)
    },
    /** Returns at once; the line is written after the ones before it. */
    record(entry) {
      const line = JSON.stringify(entry)
      chain = chain.then(() => write(line)).catch(() => {
        broken = true
      })
    },
    /** When everything recorded so far is written (or dropped). */
    flush: () => chain,
  }
}
