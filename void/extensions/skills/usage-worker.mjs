// Counts how often Claude used which skill and which plugin, from Claude's own session files
// (~/.claude/projects/**/*.jsonl). A process of its own (started by usage.mjs), because years of sessions are gigabytes:
//   node usage-worker.mjs <projects folder> <usage.json>
//
// What counts, each only once, however many files repeat it (resumed and forked sessions copy their lines):
//   - Claude starts a skill:     an assistant line with a tool_use named "Skill"; the skill is input.skill
//   - the user starts a skill:   a user line that begins with <command-name>/x</command-name>
//   - Claude uses a plugin's MCP server: a tool_use named mcp__plugin_<plugin>_<server>__<tool>
// Whether a name is a skill of the user's, one from claude.ai or a command of Claude Code itself is decided by who reads
// the numbers (usage.mjs).
//
// Later runs only read what was added: usage.json keeps for each file its size, time, how far it was read and a checksum
// of the bytes before that point (a rewritten file is read from its start again). No text of any session is kept, only
// names, numbers and times; files and ids are there as checksums. Numbers and positions are written together in one
// go, so a run that is cut off loses its last seconds and counts nothing twice.
//   { version, at, files: { <checksum>: [size, time, position, tail] }, seen: [checksum…],
//     skills: { <name>: [uses, last time] }, servers: { <plugin>_<server>: [uses, last time] } }
//   at: when a run last got through everything; null until the first one did
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const VERSION = 1
const CHUNK = 8 * 1024 * 1024
// A line longer than this is no session line; its file is left alone until it changes.
const MAX_LINE = 256 * 1024 * 1024
const TAIL = 64
const SAVE_EVERY_MS = 3000
const NEWLINE = 10
/** The names that are counted: a skill whose name has a space in it, for example, is not. */
export const NAME = /^[\p{L}\p{N}][\p{L}\p{N}_.:-]{0,199}$/u
const COMMAND = /^\s*(?:<command-message>[^<]*<\/command-message>\s*)?<command-name>\/?([^<]+)<\/command-name>/
const PLUGIN_TOOL = /^mcp__plugin_([\w-]+?)__/

const checksum = (value, length) => crypto.createHash('sha256').update(value).digest('base64url').slice(0, length)
const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The uses in one line, as { id, kind, name, time }. */
export function usesIn(line) {
  let entry
  try {
    entry = JSON.parse(line)
  } catch {
    return []
  }
  const content = entry?.message?.content
  const time = Date.parse(entry?.timestamp) || null
  const uses = []
  const add = (id, kind, name) => {
    if (typeof id === 'string' && id && typeof name === 'string' && NAME.test(name)) uses.push({ id, kind, name, time })
  }
  if (entry?.type === 'assistant' && Array.isArray(content)) {
    for (const block of content) {
      if (block?.type !== 'tool_use' || typeof block.name !== 'string') continue
      if (block.name === 'Skill') add(block.id, 'skills', typeof block.input?.skill === 'string' ? block.input.skill.trim().replace(/^\//, '') : null)
      else add(block.id, 'servers', PLUGIN_TOOL.exec(block.name)?.[1])
    }
  } else if (entry?.type === 'user') {
    const text = typeof content === 'string' ? content : Array.isArray(content) ? content.find(block => block?.type === 'text')?.text : null
    if (typeof text === 'string') add(entry.uuid, 'skills', COMMAND.exec(text)?.[1].trim())
  }
  return uses
}

// Only lines with one of these are looked at more closely.
const MARKS = ['"Skill"', '<command-name>', '"mcp__plugin_'].map(mark => Buffer.from(mark))

/** Calls `onLine` with every line of `buffer` that has one of the marks. The buffer ends with a line end. */
function markedLines(buffer, onLine) {
  const next = MARKS.map(mark => buffer.indexOf(mark))
  for (;;) {
    const hit = Math.min(...next.map(at => (at < 0 ? Infinity : at)))
    if (hit === Infinity) return
    const start = buffer.lastIndexOf(NEWLINE, hit) + 1
    const end = buffer.indexOf(NEWLINE, hit)
    onLine(buffer.toString('utf8', start, end))
    MARKS.forEach((mark, i) => {
      if (next[i] >= 0 && next[i] <= end) next[i] = buffer.indexOf(mark, end)
    })
  }
}

/** The kept state, or an empty one when there is none that can be used. */
async function load(file) {
  let kept = null
  try {
    kept = JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {}
  const usable = kept?.version === VERSION && ['files', 'skills', 'servers'].every(part => isObject(kept[part])) && Array.isArray(kept.seen)
  const map = part => new Map(usable ? Object.entries(kept[part]) : [])
  return { at: usable && typeof kept.at === 'number' ? kept.at : null, files: map('files'), skills: map('skills'), servers: map('servers'), seen: new Set(usable ? kept.seen : []) }
}

async function save(file, state) {
  const part = map => Object.fromEntries(map)
  const temporary = `${file}.${process.pid}.tmp`
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(temporary, JSON.stringify({ version: VERSION, at: state.at, files: part(state.files), seen: [...state.seen], skills: part(state.skills), servers: part(state.servers) }))
  // Windows refuses while a virus scanner or the server has the old one open for a moment.
  for (let attempt = 1; ; attempt++) {
    try {
      return await fs.rename(temporary, file)
    } catch (error) {
      if (attempt === 10) throw error
      await new Promise(resolve => setTimeout(resolve, 20 * attempt))
    }
  }
}

/** What a run left that was ended in the middle of writing. One of the last hour may still be another run's. */
async function removeLeftovers(file) {
  const [folder, name] = [path.dirname(file), path.basename(file)]
  for (const entry of await fs.readdir(folder).catch(() => [])) {
    if (!entry.startsWith(`${name}.`) || !/^\d+\.tmp$/.test(entry.slice(name.length + 1))) continue
    const left = path.join(folder, entry)
    try {
      if (Date.now() - (await fs.stat(left)).mtimeMs > 3_600_000) await fs.rm(left)
    } catch {}
  }
}

function count(state, { id, kind, name, time }) {
  const key = checksum(id, 12)
  if (state.seen.has(key)) return
  state.seen.add(key)
  const [uses, last] = state[kind].get(name) ?? [0, null]
  state[kind].set(name, [uses + 1, Math.max(last ?? 0, time ?? 0) || null])
}

/** Every .jsonl below the folder; links are not followed. */
async function sessionFiles(folder) {
  const files = []
  const walk = async dir => {
    let entries = []
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {}
    for (const entry of entries) {
      if (entry.isDirectory()) await walk(path.join(dir, entry.name))
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push(path.join(dir, entry.name))
    }
  }
  await walk(folder)
  return files
}

/** Reads what is new in one file; `progress` runs whenever counts and position fit together. Returns the bytes read. */
async function readFile(file, key, state, buffer, progress) {
  const handle = await fs.open(file, 'r')
  try {
    const { size, mtimeMs } = await handle.stat()
    const known = state.files.get(key)
    if (known?.[0] === size && known[1] === mtimeMs) return 0
    const tailAt = async position => {
      const tail = Buffer.alloc(Math.min(TAIL, position))
      await handle.read(tail, 0, tail.length, position - tail.length)
      return checksum(tail, 8)
    }
    let position = known && size >= known[2] && (await tailAt(known[2])) === known[3] ? known[2] : 0
    const start = position
    // What of a line is there already when its end comes in the next piece.
    let rest = []
    let at = position
    while (at < size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - at), at)
      if (bytesRead === 0) break
      at += bytesRead
      const piece = buffer.subarray(0, bytesRead)
      const end = piece.lastIndexOf(NEWLINE) + 1
      if (end === 0) {
        rest.push(Buffer.from(piece))
        if (at - position > MAX_LINE) {
          position = size
          break
        }
        continue
      }
      markedLines(rest.length ? Buffer.concat([...rest, piece.subarray(0, end)]) : piece.subarray(0, end), line => usesIn(line).forEach(use => count(state, use)))
      rest = end < bytesRead ? [Buffer.from(piece.subarray(end))] : []
      position = at - (bytesRead - end)
      // Not the final size yet, so the next run goes on here if this one is cut off.
      state.files.set(key, [position, 0, position, await tailAt(position)])
      await progress()
    }
    state.files.set(key, [size, mtimeMs, position, await tailAt(position)])
    return at - start
  } finally {
    await handle.close()
  }
}

export async function countUses(projects, target, { chunk = CHUNK, saveEveryMs = SAVE_EVERY_MS, onSaved } = {}) {
  await removeLeftovers(target)
  const state = await load(target)
  // Without the folder there is nothing to count; what was counted before stays.
  const files = await sessionFiles(projects)
  const buffer = Buffer.allocUnsafe(chunk)
  let saved = Date.now()
  let bytes = 0
  const progress = async () => {
    if (Date.now() - saved < saveEveryMs) return
    await save(target, state)
    saved = Date.now()
    await onSaved?.()
  }
  const there = new Set()
  for (const file of files) {
    const key = checksum(path.relative(projects, file), 16)
    there.add(key)
    try {
      bytes += await readFile(file, key, state, buffer, progress)
    } catch {
      // Gone or locked meanwhile: the next run reads it.
    }
  }
  for (const key of state.files.keys()) if (!there.has(key)) state.files.delete(key)
  state.at = Date.now()
  await save(target, state)
  return { files: files.length, bytes }
}

if (path.basename(process.argv[1] ?? '') === 'usage-worker.mjs') {
  // Behind everything else on this computer.
  try {
    os.setPriority(os.constants.priority.PRIORITY_LOW)
  } catch {}
  // The server that started it is gone: stop, nobody waits for the numbers.
  const gone = () => process.exit(1)
  process.on('disconnect', gone)
  await countUses(process.argv[2], process.argv[3])
  process.off('disconnect', gone)
  if (process.connected) process.disconnect()
}
