// Reading other programs' files without disturbing them: only reads, and each file is read again only after it
// changed (modification time or size), so polling every few seconds costs a stat call per file.
import fs from 'node:fs/promises'

export const attempt = async (fn, fallback) => {
  try {
    return await fn()
  } catch {
    return fallback
  }
}
export const parse = text => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
/** An ISO date or epoch milliseconds -> epoch milliseconds, or null. */
export const ms = value => {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null
  return value ? Date.parse(value) || null : null
}

const memo = new Map()
/** The value made from a file by `make(file, stat)`, kept until the file changes; null when the file is missing. */
export async function cached(kind, file, make) {
  const st = await attempt(() => fs.stat(file), null)
  if (!st || !st.isFile()) {
    memo.delete(`${kind}:${file}`)
    return null
  }
  const key = `${kind}:${file}`
  const hit = memo.get(key)
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.value
  const value = await attempt(() => make(file, st), null)
  memo.set(key, { mtimeMs: st.mtimeMs, size: st.size, value })
  return value
}

/** A JSON file, parsed. */
export const readJson = file => cached('json', file, async f => JSON.parse(await fs.readFile(f, 'utf8')))

/** The complete lines in the last `bytes` of a file (the first, cut-off line dropped), parsed as JSON. */
export const tailJsonLines = (file, bytes = 512 * 1024) =>
  cached(`tail${bytes}`, file, async (f, st) => {
    const fh = await fs.open(f, 'r')
    try {
      const len = Math.min(st.size, bytes)
      const buf = Buffer.alloc(len)
      await fh.read(buf, 0, len, st.size - len)
      const lines = buf.toString('utf8').split('\n')
      if (len < st.size) lines.shift()
      return lines.map(parse).filter(Boolean)
    } finally {
      await fh.close()
    }
  })

/** The first `bytes` of a file as text. */
export async function head(file, bytes = 1024) {
  const fh = await attempt(() => fs.open(file, 'r'), null)
  if (!fh) return ''
  try {
    const buf = Buffer.alloc(bytes)
    const { bytesRead } = await fh.read(buf, 0, bytes, 0)
    return buf.subarray(0, bytesRead).toString('utf8')
  } finally {
    await fh.close()
  }
}

export const readdir = dir => attempt(() => fs.readdir(dir, { withFileTypes: true }), [])
