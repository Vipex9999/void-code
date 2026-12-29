// Cloud Sync: the folder of a thread without a project, and putting files from the cloud into place. Claude's session
// files (native-claude.mjs) come and go through the same functions.
//
// Two rules hold for every file: a name from the cloud is checked before anything is written (paths.mjs), and a file
// that is already here is never lost. If it holds something the cloud does not, it stays beside the new one as
// <name>.void-backup, then .void-backup-2 and so on. These copies are not uploaded.
//
// Errors besides those of crypto.mjs:
//   unsafe_path  a name that could lead out of its folder, or one an honest package never has
//   changed      a file changed while it was read or replaced; it is as it was, try the thread again later
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fail } from './crypto.mjs'
import { below, isSafeName } from './paths.mjs'

const MB = 1024 * 1024
export const LIMITS = Object.freeze({
  /** All session files of a thread. More stay here; the thread goes on there with its stored messages. */
  sessions: 200 * MB,
  /** The folder of a thread without a project. A larger one stays here. */
  folder: 200 * MB,
  folderFiles: 5000,
  attachment: 100 * MB,
})

const BACKUP = /\.void-(?:backup(?:-\d+)?|part)$/i
/**
 * Never leaves a PC, whatever the case: what can be made again, and keys. The same test runs on the way in, since a
 * `.git` from elsewhere could run programs. `git~1` is the short name Windows gives a `.git`.
 */
export const isExcluded = name => /^(?:node_modules|\.git|git~\d+|\.venv|dist|\.env.*|.*\.(?:pem|key|pfx|p12)|id_.*|\.ssh|\.npmrc|[._]netrc|\.git-credentials)$/i.test(name) || BACKUP.test(name)
/** Of these nobody has to hear that they stay: one command brings them back, or they are copies of our own. */
const isUnmissed = name => /^(?:node_modules|\.venv)$/i.test(name) || BACKUP.test(name)
/** What of a folder stays on this PC, by its last name and each one once. @param {{ name: string }[]} skipped */
export const missedOf = skipped => [...new Set(skipped.map(({ name }) => path.posix.basename(name)).filter(name => !isUnmissed(name)))].sort()

const lstat = file => fs.promises.lstat(file).catch(error => error.code === 'ENOENT' || error.code === 'ENOTDIR' ? null : Promise.reject(error))
/** What Windows and macOS take for the same name; on Linux both can lie side by side. */
const folded = name => name.normalize('NFC').toLowerCase()

// ---- reading ----

/**
 * The files below a folder that may leave this PC. Links are never followed. Empty folders do not come along. Throws
 * what the system says (ENOENT) when the folder itself is not there: that is not the same as an empty one.
 * @param {string} folder
 * @param {{ maxBytes?: number, maxFiles?: number, excluded?: (name: string) => boolean }} [opts]
 * @returns {Promise<{ files: { name: string, file: string, size: number, mtimeMs: number }[], bytes: number,
 *   skipped: { name: string, reason: 'excluded'|'link'|'name'|'unreadable' }[], over: null|'size'|'count' }>}
 *   over: a limit was reached; then no file goes, a part of a folder would be worse than none
 */
export async function collectFolder(folder, { maxBytes = LIMITS.folder, maxFiles = LIMITS.folderFiles, excluded = isExcluded } = {}) {
  const files = [], skipped = []
  let bytes = 0
  const walk = async (dir, prefix) => {
    const seen = new Set()
    let entries
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true })
    } catch (error) {
      if (!prefix) throw error
      return void skipped.push({ name: prefix.slice(0, -1), reason: 'unreadable' })
    }
    for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : 1)) {
      const name = prefix + entry.name
      const file = path.join(dir, entry.name)
      const reason = excluded(entry.name) ? 'excluded' : entry.isSymbolicLink() ? 'link'
        : !isSafeName(entry.name) || seen.has(folded(entry.name)) || !(entry.isDirectory() || entry.isFile()) ? 'name' : null
      if (reason) {
        skipped.push({ name, reason })
        continue
      }
      seen.add(folded(entry.name))
      if (entry.isDirectory()) {
        const over = await walk(file, `${name}/`)
        if (over) return over
        continue
      }
      const stat = await lstat(file).catch(() => null)
      if (!stat?.isFile()) {
        skipped.push({ name, reason: 'unreadable' })
        continue
      }
      files.push({ name, file, size: stat.size, mtimeMs: stat.mtimeMs })
      bytes += stat.size
      if (bytes > maxBytes) return 'size'
      if (files.length > maxFiles) return 'count'
    }
    return null
  }
  const over = await walk(folder, '') ?? null
  return over ? { files: [], bytes: 0, skipped, over } : { files, bytes, skipped, over }
}

/** The bytes of a file from collectFolder() or collectSessions(), and an error at the end if it is no longer the same. */
export async function* readEntry({ file, size, mtimeMs }) {
  let total = 0
  if (size > 0 && await lstat(file)) {
    for await (const chunk of fs.createReadStream(file, { end: size - 1 })) {
      total += chunk.length
      yield chunk
    }
  }
  const stat = await lstat(file)
  if (total !== size || stat?.size !== size || stat.mtimeMs !== mtimeMs) fail('changed', 'a file changed while it was read')
}

/** SHA-256 of a file, in hex. */
export async function hashFile(file) {
  const hash = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

/** Whether the first `length` bytes of two files are the same. */
async function sameStart(a, b, length) {
  const handles = []
  try {
    for (const file of [a, b]) handles.push(await fs.promises.open(file, 'r'))
    const [one, two] = [Buffer.allocUnsafe(MB), Buffer.allocUnsafe(MB)]
    for (let at = 0; at < length;) {
      const part = Math.min(MB, length - at)
      // Both reads are of a local file: less than asked for means that the file became shorter.
      const read = await Promise.all([handles[0].read(one, 0, part, at), handles[1].read(two, 0, part, at)])
      if (read.some(({ bytesRead }) => bytesRead !== part)) fail('changed', 'a file changed while it was compared')
      if (!one.subarray(0, part).equals(two.subarray(0, part))) return false
      at += part
    }
    return true
  } finally {
    for (const handle of handles) await handle.close()
  }
}

// ---- writing ----

/** All names of a package at once: nothing is written when one of them is not sound. */
export function checkNames(names, { excluded = isExcluded } = {}) {
  const files = new Set(), folders = new Set()
  for (const name of names) {
    below('', name)
    const parts = folded(name).split('/')
    if (parts.some(excluded)) fail('unsafe_path', 'a package holds a file that never leaves a PC')
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'))
    if (files.has(parts.join('/'))) fail('unsafe_path', 'a package names the same file twice')
    files.add(parts.join('/'))
  }
  for (const name of files) if (folders.has(name)) fail('unsafe_path', 'a package names something as a file and as a folder')
}

/**
 * Writes files from the cloud into an own, new folder first, so that nothing half arrived ever reaches its place.
 * @param {string} staging  a folder that does not exist yet; the caller removes it afterwards
 * @param {{ name: string, size: number }[]} files
 * @param {(file: object) => AsyncIterable<Buffer>} load  for example joinPieces() of blobs.mjs
 * @returns {Promise<{ name: string, size: number, staged: string, hash: string }[]>}
 */
export async function stageFiles(staging, files, load, opts) {
  checkNames(files.map(file => file.name), opts)
  // Only for this account, as Claude keeps its sessions too: elsewhere than on Windows others could read them.
  await fs.promises.mkdir(path.dirname(staging), { recursive: true, mode: 0o700 })
  await fs.promises.mkdir(staging, { mode: 0o700 })
  const result = []
  for (const { name, size, ...rest } of files) {
    const staged = below(staging, name)
    await fs.promises.mkdir(path.dirname(staged), { recursive: true, mode: 0o700 })
    const hash = crypto.createHash('sha256')
    const handle = await fs.promises.open(staged, 'wx', 0o600)
    let total = 0
    try {
      for await (const chunk of load({ name, size, ...rest })) {
        total += chunk.length
        if (total > size) break
        hash.update(chunk)
        await handle.writeFile(chunk)
      }
      await handle.sync()
    } finally {
      await handle.close()
    }
    if (total !== size) fail('altered', `a file has not the ${size} bytes it should have`)
    result.push({ name, size, staged, hash: hash.digest('hex') })
  }
  return result
}

/** Virus scanners and the search index hold a file open for a moment, and Windows then refuses to replace it. */
async function patiently(action) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await action()
    } catch (error) {
      if (attempt >= 6 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error
      await wait(50 * 2 ** attempt)
    }
  }
}

/** A copy counts only once it is on the disk: what it stands for is replaced right after. */
async function copyWhole(from, to) {
  await fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL)
  const handle = await fs.promises.open(to, 'r+')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** @returns {Promise<{ backup: string, linked: boolean }>}  linked: it is the file itself under a second name */
async function keepBackup(file) {
  const own = await fs.promises.lstat(file, { bigint: true })
  for (let i = 1; i <= 1000; i++) {
    const backup = `${file}.void-backup${i === 1 ? '' : `-${i}`}`
    try {
      // A second name for the same bytes: at no moment is the file missing or only half copied.
      await fs.promises.link(file, backup)
      return { backup, linked: true }
    } catch (error) {
      if (error.code === 'EEXIST') {
        const stat = await fs.promises.lstat(backup, { bigint: true })
        // This very copy was made before, then something stopped us.
        if (stat.ino === own.ino && stat.dev === own.dev && own.ino !== 0n) return { backup, linked: true }
        continue
      }
      // A drive without such second names (exFAT).
      try {
        await copyWhole(file, backup)
        return { backup, linked: false }
      } catch (copyError) {
        if (copyError.code !== 'EEXIST') throw copyError
      }
    }
  }
  return fail('invalid', 'a file has too many backups')
}

/** Replaces `target` in one step, also from another drive. check() runs right before it, each time it is tried. */
async function moveOver(staged, target, check) {
  const replaceWith = file => patiently(async () => {
    await check()
    await fs.promises.rename(file, target)
  })
  try {
    await replaceWith(staged)
  } catch (error) {
    if (error.code !== 'EXDEV') throw error
    const part = `${target}.void-part`
    // One left from before may be half a file, and a link would lead the copy elsewhere.
    await fs.promises.rm(part, { force: true })
    try {
      await copyWhole(staged, part)
      await replaceWith(part)
    } catch (copyError) {
      await fs.promises.rm(part, { force: true }).catch(() => {})
      throw copyError
    }
    await fs.promises.rm(staged, { force: true }).catch(() => {})
  }
}

/** Makes the folders on the way to a file. False when a link or a file is in the way: writing would end up elsewhere. */
async function makeWay(root, name) {
  await fs.promises.mkdir(root, { recursive: true, mode: 0o700 })
  let dir = root
  for (const part of name.split('/').slice(0, -1)) {
    dir = path.join(dir, part)
    const stat = await lstat(dir)
    if (!stat) await fs.promises.mkdir(dir, { mode: 0o700 })
    else if (!stat.isDirectory()) return false
  }
  return true
}

/**
 * Puts one staged file into its place. Whatever goes wrong, and whoever writes at the same moment: the file that was
 * here is either still in its place or beside the new one, with everything that was written to it.
 * @param {string} root
 * @param {{ name: string, staged: string }} file  the staged file is used up
 * @param {{ grows?: boolean, known?: string }} rule
 *   grows: the file is only ever added to. One that is the beginning of the new one is replaced, and one that begins
 *          with the new one stays, because it is further on
 *   known: SHA-256 of the state the cloud has already seen; a file that still has it is replaced
 * @returns {Promise<{ result: 'placed'|'same'|'ahead'|'blocked', backup?: string }>}
 */
export async function putFile(root, { name, staged }, { grows = false, known } = {}) {
  const target = below(root, name)
  if (!await makeWay(root, name)) return { result: 'blocked' }
  const there = await lstat(target)
  if (there && !there.isFile()) return { result: 'blocked' }
  // Also a file nobody will miss keeps its second name until it is replaced: an agent may add to it at any moment.
  const untouched = stat => stat?.size === there?.size && stat?.mtimeMs === there?.mtimeMs && stat?.ino === there?.ino
  const check = async () => untouched(await lstat(target)) || fail('changed', 'a file changed while it was replaced')
  if (!there) {
    await moveOver(staged, target, check)
    return { result: 'placed' }
  }
  // On Linux a script stays one that can be started, and what others may read stays so.
  if (process.platform !== 'win32') await fs.promises.chmod(staged, there.mode & 0o777)
  const { size } = await fs.promises.lstat(staged)
  const start = (there.size === size || grows) && await sameStart(target, staged, Math.min(there.size, size))
  if (start && there.size === size) return { result: 'same' }
  if (start && there.size > size) return { result: 'ahead' }
  const spare = start || (!!known && await hashFile(target) === known)
  const { backup, linked } = await keepBackup(target)
  try {
    await moveOver(staged, target, check)
  } catch (error) {
    if (await lstat(target).catch(() => null)) await fs.promises.rm(backup, { force: true }).catch(() => {})
    throw error
  }
  if (spare && (!linked || untouched(await lstat(backup)))) {
    try {
      await patiently(() => fs.promises.rm(backup, { force: true }))
      return { result: 'placed' }
    } catch {}
  }
  return { result: 'placed', backup }
}

/**
 * A folder of its own for a thread that arrives without a project: <root>/<name>, or <name>-2 and so on.
 * The folder exists afterwards, so two threads that arrive at the same moment never share one.
 */
export async function claimFolder(root, name) {
  await fs.promises.mkdir(root, { recursive: true })
  const base = isSafeName(name) ? name : 'thread'
  for (let i = 1; i <= 1000; i++) {
    const folder = path.join(root, i === 1 ? base : `${base}-${i}`)
    try {
      await fs.promises.mkdir(folder)
      return folder
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  return fail('invalid', `every folder for ${base} is taken`)
}

/**
 * How a file from the cloud is spelled here. "Notes.md" of a Windows PC is the "notes.md" that is here already, and "ü" of
 * one letter is the one of two: otherwise Linux would keep both side by side, and the old one would go back to the cloud.
 */
function spelling(root) {
  const folders = new Map()
  const namesIn = async dir => {
    if (!folders.has(dir)) {
      const entries = await fs.promises.readdir(dir).catch(() => [])
      folders.set(dir, { exact: new Set(entries), folded: new Map(entries.sort().reverse().map(name => [folded(name), name])) })
    }
    return folders.get(dir)
  }
  return async name => {
    const parts = []
    for (const part of name.split('/')) {
      const known = await namesIn(path.join(root, ...parts))
      const own = known.exact.has(part) ? part : known.folded.get(folded(part)) ?? part
      known.exact.add(own)
      known.folded.set(folded(own), own)
      parts.push(own)
    }
    return parts.join('/')
  }
}

/** `known` of placeFolder() after an upload: one state for each file, however it was spelled before. */
export function withHashes(known = {}, hashes = {}) {
  const now = new Set(Object.keys(hashes).map(folded))
  return { ...Object.fromEntries(Object.entries(known).filter(([name]) => !now.has(folded(name)))), ...hashes }
}

/**
 * Puts the staged files of a thread without a project into its folder. Nothing is ever deleted: a file that was
 * removed on the other PC is only named.
 * @param {string} folder
 * @param {{ name: string, staged: string, hash: string }[]} files  from stageFiles()
 * @param {Record<string, string>} [known]  the answer of the last time (or the hashes of the last upload)
 * @returns {Promise<{ placed: string[], backups: string[], blocked: string[], leftover: string[], known: Record<string, string> }>}
 *   blocked: a link or a folder is in the way here; leftover: gone on the other PC, still here; known: for the next time
 */
export async function placeFolder(folder, files, known = {}) {
  checkNames(files.map(file => file.name))
  const placed = [], backups = [], blocked = [], leftover = [], next = {}
  const seen = new Map(Object.entries(known).map(([name, hash]) => [folded(name), hash])), here = spelling(folder)
  for (const file of files) {
    const { result, backup } = await putFile(folder, { ...file, name: await here(file.name) }, { known: seen.get(folded(file.name)) })
    if (result === 'blocked') blocked.push(file.name)
    else next[file.name] = file.hash
    if (result === 'placed') placed.push(file.name)
    if (backup) backups.push(backup)
  }
  const names = new Set(files.map(file => folded(file.name)))
  for (const name of Object.keys(known)) if (!names.has(folded(name)) && await lstat(below(folder, name))) leftover.push(name)
  return { placed, backups, blocked, leftover, known: next }
}
