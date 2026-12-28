// Cloud Sync: Claude's own session files, so that a thread goes on in the same session on the other PC. Without them it
// still goes on, from the messages Void Code has stored.
//
// <config folder>/projects/<name of the working folder>/<session>.jsonl, and for some sessions a folder <session>/ with
// what subagents and tools left. The content stays byte for byte as it is, paths included: only then can the next PC
// see that its own file is the beginning of the new one. Nothing else in Claude's folders is read or written.
import fs from 'node:fs'
import path from 'node:path'
import { fail } from './crypto.mjs'
import { below } from './paths.mjs'
import { checkNames, collectFolder, LIMITS, putFile, stageFiles } from './scratch.mjs'

/** Longer names are cut by Claude and get a number that only its own program can work out. */
const MAX_NAME = 200
export const isSessionId = id => typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)

/** How Claude names the folder of a working folder. */
export const claudeName = cwd => cwd.replace(/[^a-zA-Z0-9]/g, '-')

/**
 * Claude's folder for a working folder, or null when the name would be too long.
 * @param {string} configDir  CLAUDE_CONFIG_DIR of the account, usually ~/.claude
 */
export function projectFolder(configDir, cwd) {
  let real = path.resolve(cwd)
  try {
    // Claude names it after the folder a link leads to. Not the native realpath: that one also rewrites drives.
    real = fs.realpathSync(real)
  } catch {}
  if (process.platform === 'darwin') real = real.normalize('NFC')
  const name = claudeName(real)
  return name.length > MAX_NAME ? null : path.join(configDir, 'projects', name)
}

/** The project folder that holds a session: the last one written, as Void Code itself decides it. */
async function locate(configDir, id) {
  const projects = path.join(configDir, 'projects')
  let newest = null
  for (const entry of await fs.promises.readdir(projects, { withFileTypes: true }).catch(() => [])) {
    const folder = path.join(projects, entry.name)
    const stat = await fs.promises.lstat(path.join(folder, `${id}.jsonl`)).catch(() => null)
    if (stat?.isFile() && !(newest?.stat.mtimeMs >= stat.mtimeMs)) newest = { folder, stat }
  }
  return newest
}

// Only our own backups stay out: whatever Claude has put into a session's folder belongs to the session.
const excluded = name => /\.void-(?:backup(?:-\d+)?|part)$/i.test(name)

/**
 * The session files of a thread with all its subagents.
 * @param {{ configDir: string, ids: string[], maxBytes?: number }} from
 * @returns {Promise<{ files: { name: string, file: string, size: number, mtimeMs: number }[], bytes: number, missing: string[], over: null|'size' }>}
 *   name: below Claude's project folder; over: too much, then none of them goes; missing: no file for these sessions
 */
export async function collectSessions({ configDir, ids, maxBytes = LIMITS.sessions }) {
  const files = [], missing = []
  let bytes = 0
  for (const id of new Set(ids)) {
    const found = isSessionId(id) ? await locate(configDir, id) : null
    if (!found) {
      missing.push(id)
      continue
    }
    const { folder, stat } = found
    bytes += stat.size
    files.push({ name: `${id}.jsonl`, file: path.join(folder, `${id}.jsonl`), size: stat.size, mtimeMs: stat.mtimeMs })
    const more = path.join(folder, id)
    if ((await fs.promises.lstat(more).catch(() => null))?.isDirectory()) {
      const beside = await collectFolder(more, { maxBytes, maxFiles: Infinity, excluded })
      if (beside.over) return { files: [], bytes: 0, missing, over: 'size' }
      bytes += beside.bytes
      for (const file of beside.files) files.push({ ...file, name: `${id}/${file.name}` })
    }
    if (bytes > maxBytes) return { files: [], bytes: 0, missing, over: 'size' }
  }
  return { files, bytes, missing, over: null }
}

/** Throws unless every name belongs to one of these sessions: a package has no other business in Claude's folder. */
function checkSessionNames(names, ids) {
  checkNames(names, { excluded })
  const own = new Set(ids.filter(isSessionId))
  for (const name of names) {
    const [first, ...rest] = name.split('/')
    if (!own.has(rest.length ? first : first.replace(/\.jsonl$/, '')) || (!rest.length && !first.endsWith('.jsonl'))) {
      fail('unsafe_path', 'a package names a file that belongs to no session of its thread')
    }
  }
}

/** stageFiles() of scratch.mjs for session files. `ids`: the sessions of the thread. */
export async function stageSessions(staging, files, ids, load) {
  checkSessionNames(files.map(file => file.name), ids)
  return stageFiles(staging, files, load, { excluded })
}

/**
 * Puts staged session files where Claude looks for them on this PC. Call it only when no session of the thread runs.
 * @param {object} to
 * @param {string} to.configDir
 * @param {{ id: string, cwd: string }[]} to.sessions  every session of the thread and the folder it goes on in here
 * @param {{ name: string, staged: string }[]} to.files  from stageSessions()
 * @returns {Promise<{ placed: string[], backups: string[], ahead: string[], blocked: string[], tooLong: string[] }>}
 *   ahead: the file here already holds everything and more, it stays; blocked: something else has its place;
 *   tooLong: sessions whose folder name Claude would cut. All of these go on from the stored messages at worst.
 */
export async function placeSessions({ configDir, sessions, files }) {
  checkSessionNames(files.map(file => file.name), sessions.map(session => session.id))
  const placed = [], backups = [], ahead = [], blocked = [], tooLong = []
  for (const { id, cwd } of new Map(sessions.map(session => [session.id, session])).values()) {
    // The .jsonl comes last: once it is there, the session is whole.
    const own = files.filter(file => file.name.startsWith(`${id}/`)).concat(files.filter(file => file.name === `${id}.jsonl`))
    if (!own.length) continue
    const root = projectFolder(configDir, cwd)
    if (!root) {
      tooLong.push(id)
      continue
    }
    for (const file of own) {
      const { result, backup } = await putFile(root, file, { grows: file.name.endsWith('.jsonl') })
      if (result === 'placed') placed.push(below(root, file.name))
      if (result === 'ahead') ahead.push(below(root, file.name))
      if (result === 'blocked') blocked.push(below(root, file.name))
      if (backup) backups.push(backup)
    }
  }
  return { placed, backups, ahead, blocked, tooLong }
}
