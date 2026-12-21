// What the move writes down so it can be continued or taken back at any point (void/desktop/move-steps.cjs).
//
//   <LOCALAPPDATA>/void-code-backup/t3-move.json            how things stand, read by home.cjs at every start
//   <LOCALAPPDATA>/void-code-backup/t3-move-<date>/         one move: plan.json, journal.json, copies, move.log
//
// Every change is written into the journal before it happens ("begun") and ticked off after it ("done"). Undoing goes
// backwards through that list, looks at what is really there and may itself be interrupted and repeated.
// It is all synchronous on purpose: nothing else may happen between a change and its entry.
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const near = name => require(`./${path.basename(__filename).startsWith('void-') ? 'void-' : ''}${name}.cjs`)
const { isInside, samePath } = near('move-paths')

const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY', 'EEXIST'])
const isBusy = error => BUSY.has(error?.code)

/** An error with a reason the window has words for. */
class MoveError extends Error {
  constructor(code, message, details) {
    super(message)
    this.code = code
    this.details = details
  }
}

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** Windows refuses while a virus scanner or a stopping program still has the file open: try for `ms`, then give up. */
function patiently(act, ms = 3000) {
  const end = Date.now() + ms
  for (;;) {
    try {
      return act()
    } catch (error) {
      if (!isBusy(error) || Date.now() >= end) throw error
      sleep(Math.min(200, Math.max(10, end - Date.now())))
    }
  }
}

const lstat = p => {
  try {
    return fs.lstatSync(p, { bigint: true })
  } catch {
    return null
  }
}
const exists = p => lstat(p) !== null

// A program folder of Electron's holds app.asar, which the fs of Electron shows as a folder: without this switch
// deleting it ends in the middle. Only here: the move's own files are loaded out of such an archive.
/** Deletes a folder with all in it, a link only as a link. Waits up to `ms` for files in use. */
function removeTree(target, ms = 0) {
  const before = process.noAsar
  process.noAsar = true
  try {
    removeAll(target, ms)
  } finally {
    process.noAsar = before
  }
}

// Not fs.rmSync: in the Node of this Electron it leaves files alone, without an error, when an umlaut is in their path.
/** Deletes a file; that it is not there is fine. */
function removeFile(file) {
  guard(file)
  try {
    fs.unlinkSync(file)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

function removeAll(target, ms) {
  const stat = lstat(target)
  if (!stat) return
  if (!stat.isDirectory()) {
    if (!stat.isSymbolicLink() || process.platform !== 'win32') return patiently(() => removeFile(target), ms)
    // A junction goes like an empty folder, a link to a file like a file.
    guard(target)
    try {
      return fs.rmdirSync(target)
    } catch {
      return patiently(() => removeFile(target), ms)
    }
  }
  guard(target)
  for (const name of fs.readdirSync(target)) removeAll(path.join(target, name), ms)
  patiently(() => fs.rmdirSync(target), ms)
}

/** Tells whether a folder is the very same one after a rename: number of the file on its drive. */
const identity = p => {
  const stat = lstat(p)
  return stat && stat.ino !== 0n ? `${stat.dev}:${stat.ino}` : null
}

/** In a test nothing outside the test folder may change; a path outside ends the run at once. */
function guard(...targets) {
  if (!process.env.VOID_MOVE_TEST) return
  const root = process.env.VOID_MOVE_TEST_ROOT
  if (!root || !path.isAbsolute(root)) throw new Error('VOID_MOVE_TEST needs VOID_MOVE_TEST_ROOT')
  for (const target of targets) {
    if (!isInside(root, target)) throw new Error(`test run refused to touch ${target}: outside ${root}`)
  }
}

const readJson = file => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** Whole or not at all, also when the power goes. */
function writeAtomic(file, data, { mode, mtimeMs } = {}) {
  guard(file)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const staging = `${file}.${process.pid}.void-tmp`
  const fd = fs.openSync(staging, 'w', mode ?? 0o644)
  try {
    fs.writeFileSync(fd, data)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  if (mode !== undefined && process.platform !== 'win32') fs.chmodSync(staging, mode)
  if (mtimeMs !== undefined) fs.utimesSync(staging, mtimeMs / 1000, mtimeMs / 1000)
  try {
    patiently(() => fs.renameSync(staging, file))
  } catch (error) {
    removeFile(staging)
    throw error
  }
}

const writeJson = (file, value) => writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`)

function copyFile(from, to) {
  guard(to)
  fs.mkdirSync(path.dirname(to), { recursive: true })
  fs.copyFileSync(from, to, fs.constants.COPYFILE_FICLONE)
  let fd
  try {
    fd = fs.openSync(to, 'r+')
    fs.fsyncSync(fd)
  } catch {
    // A read-only original has a read-only copy; it is written, only not forced to the drive.
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

/** Copies files and folders, never through a link or junction (one in the data folder leads to ~/.gemini). */
function copyTree(from, to) {
  const stat = fs.lstatSync(from)
  if (stat.isSymbolicLink()) return
  if (stat.isDirectory()) {
    guard(to)
    fs.mkdirSync(to, { recursive: true })
    for (const name of fs.readdirSync(from)) copyTree(path.join(from, name), path.join(to, name))
  } else if (stat.isFile()) {
    guard(to)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(from, to)
  }
}

const hash = data => crypto.createHash('sha256').update(data).digest('hex')
const hashFile = file => {
  try {
    return hash(fs.readFileSync(file))
  } catch {
    return null
  }
}

// ---- the pointer: how things stand ----

const backupRoot = localAppData => path.join(localAppData, 'void-code-backup')
const pointerFile = localAppData => path.join(backupRoot(localAppData), 't3-move.json')

/**
 * null when nothing was ever moved. A pointer that cannot be read (it is written whole or not at all, so someone
 * else broke it) is rebuilt from the newest journal: an unfinished move must never be taken for none.
 */
function readPointer(localAppData) {
  const file = pointerFile(localAppData)
  const pointer = readJson(file)
  if (pointer && typeof pointer === 'object' && pointer.version === 1) return pointer
  if (!exists(file)) return null
  const root = backupRoot(localAppData)
  for (const name of fs.readdirSync(root).filter(n => /^t3-move-\d/.test(n)).sort().reverse()) {
    const plan = readJson(path.join(root, name, 'plan.json'))
    const journal = readJson(path.join(root, name, 'journal.json'))
    if (!plan || !journal) continue
    const unfinished = ['running', 'rollingback'].includes(journal.state)
    return { ...pointerOf(plan), state: unfinished ? 'running' : journal.state, dir: path.join(root, name), entries: 0, pending: [], leftovers: [] }
  }
  return null
}

const pointerOf = plan => ({
  version: 1,
  mode: plan.mode,
  from: plan.from,
  to: plan.to,
  profileFrom: plan.profileFrom,
  profileTo: plan.profileTo,
})

function updatePointer(localAppData, patch) {
  const next = { version: 1, ...readPointer(localAppData), ...patch }
  writeJson(pointerFile(localAppData), next)
  return next
}

/**
 * An app starts on data of an unfinished move: from now on there is newer work in it, which a later way back must not
 * cover with the old copy. A file of its own, so no other writer of the pointer can lose it.
 */
function markStarted(pointer) {
  if (pointer?.dir && exists(pointer.dir)) writeAtomic(startedFile(pointer.dir), '')
}
const startedFile = dir => path.join(dir, 'started')
const wasStarted = dir => exists(startedFile(dir))
const forgetStarted = dir => removeFile(startedFile(dir))

const stamp = (now = new Date()) => {
  const two = n => String(n).padStart(2, '0')
  return `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
}

/** A new move's folder with its plan; the pointer names it from now on. */
function createMove(plan) {
  const root = backupRoot(plan.localAppData)
  guard(root)
  fs.mkdirSync(root, { recursive: true })
  let dir = path.join(root, `t3-move-${stamp()}`)
  for (let n = 2; exists(dir); n++) dir = path.join(root, `t3-move-${stamp()}-${n}`)
  fs.mkdirSync(dir)
  writeJson(path.join(dir, 'plan.json'), { ...plan, dir })
  writeJson(path.join(dir, 'journal.json'), { version: 1, state: 'running', steps: {}, ops: [] })
  updatePointer(plan.localAppData, { ...pointerOf(plan), state: 'running', dir, entries: 0, pending: [], leftovers: [], usable: true, error: null })
  return dir
}

/**
 * One runner at a time, also when its window is gone and a second one opens. An open exclusive transaction: the
 * system drops it with the process, so a killed runner never leaves a lock behind. null when it is not free in `ms`.
 */
function takeLock(file, ms = 0) {
  const { DatabaseSync } = require('node:sqlite')
  guard(file)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const end = Date.now() + ms
  for (;;) {
    let db
    try {
      db = new DatabaseSync(file)
      db.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE')
      return { release: () => db.close() }
    } catch (error) {
      try {
        db?.close()
      } catch {}
      if (error?.errcode !== 5 && error?.errcode !== 6) throw error
      if (Date.now() >= end) return null
      sleep(200)
    }
  }
}

// ---- the journal of one move ----

class Journal {
  /**
   * hooks.at(step, moment): the test's place to fail or die. hooks.undoDatabase / undoText: see undoDatabase() and
   * undoFile(). hooks.putBack(folder): brings what an app made in a folder of the move along. hooks.undoSince: after all
   * is back, what names those things is turned back as well.
   */
  constructor(dir, hooks = {}) {
    this.dir = dir
    this.file = path.join(dir, 'journal.json')
    this.data = readJson(this.file) ?? { version: 1, state: 'running', steps: {}, ops: [] }
    this.hooks = hooks
    this.step = null
  }

  save() {
    writeJson(this.file, this.data)
  }

  get ops() {
    return this.data.ops
  }

  at(moment) {
    this.hooks.at?.(this.step, moment)
  }

  find(kind, key) {
    return this.ops.find(op => op.kind === kind && op.key === key)
  }

  begin(op) {
    this.ops.push({ step: this.step, state: 'begun', ...op })
    this.save()
    this.at('begun')
    return this.ops.at(-1)
  }

  finish(op) {
    this.at('mid')
    op.state = 'done'
    this.save()
  }

  drop(op) {
    this.data.ops = this.ops.filter(o => o !== op)
    this.save()
  }

  happened(op) {
    if (op.ident && identity(op.to) === op.ident) return true
    return !op.ident && exists(op.to) && !exists(op.from)
  }

  /** After an interruption: what was begun has either happened or not. */
  settle() {
    for (const op of this.ops.filter(o => o.kind === 'rename' && o.state === 'begun')) {
      if (this.happened(op)) {
        op.state = 'done'
        this.save()
      } else this.drop(op)
    }
  }

  /** A rename, kept in the journal. Throws like fs.renameSync when it is not possible within `patience`. */
  rename(from, to, { patience = 3000, ...tag } = {}) {
    guard(from, to)
    const key = `${from} -> ${to}`
    let op = this.find('rename', key)
    if (op?.state === 'done') return op
    if (!op) op = this.begin({ kind: 'rename', key, from, to, ident: identity(from), ...tag })
    if (!this.happened(op)) {
      try {
        // Renaming onto an existing folder fails on Windows; on Linux it would swallow an empty one.
        if (exists(to)) throw Object.assign(new Error(`${to} is in the way`), { code: 'EEXIST_TARGET' })
        fs.mkdirSync(path.dirname(to), { recursive: true })
        patiently(() => fs.renameSync(from, to), patience)
      } catch (error) {
        this.drop(op)
        throw error
      }
    }
    this.finish(op)
    return op
  }

  /** Puts something out of the way (never deletes it): into this move's folder, or beside it on another drive. */
  aside(target, options) {
    if (!exists(target)) return
    const n = this.ops.length
    try {
      this.rename(target, path.join(this.dir, 'aside', `${n}-${path.basename(target)}`), { aside: true, ...options })
    } catch (error) {
      if (error.code !== 'EXDEV') throw error
      this.rename(target, `${target}.before-void-${n}`, { aside: true, ...options })
    }
  }

  mkdir(target) {
    guard(target)
    if (exists(target)) return
    const op = this.find('mkdir', target) ?? this.begin({ kind: 'mkdir', key: target })
    fs.mkdirSync(target, { recursive: true })
    this.finish(op)
  }

  /** Call before a file is changed, made or deleted: keeps a copy once, the first state counts. */
  keep(file, { external = false } = {}) {
    guard(file)
    if (this.find('file', file)) return
    const stat = lstat(file)
    const op = { kind: 'file', key: file, external, existed: stat !== null }
    if (stat) {
      // Numbers come again once entries were dropped, and Windows does not copy over a hidden file (every .git is one).
      let n = this.ops.length
      do op.copy = path.join(this.dir, 'files', `${n++}-${path.basename(file)}`)
      while (exists(op.copy))
      copyFile(file, op.copy)
      op.mode = Number(stat.mode) & 0o777
      op.mtimeMs = Number(stat.mtimeMs)
    }
    this.begin(op)
  }

  write(file, data, options) {
    this.keep(file, options)
    const op = this.find('file', file)
    writeAtomic(file, data, { mode: op.mode })
    this.at('mid')
  }

  /** The state files were left in: undoing puts the copy back only when nobody else wrote since. */
  seal() {
    for (const op of this.ops.filter(o => o.kind === 'file' && o.step === this.step)) {
      op.after = hashFile(op.key)
      op.state = 'done'
    }
    this.save()
  }

  /**
   * Before the steps run again on a way back that stopped: what is undone goes from the list, also when the tick was
   * missing (cut off right after it), so the steps do it anew. Files the way back did not get to may have been written
   * by an app meanwhile, and seal() would take that for our own: they are marked for good.
   */
  forgetUndone() {
    const undone = op => op.state === 'undone' || (op.kind === 'rename' && !this.happened(op)) || (op.kind === 'mkdir' && !exists(op.key))
    this.data.ops = this.ops.filter(op => !undone(op))
    for (const op of this.ops.filter(o => o.kind === 'file' && o.after)) {
      const now = hashFile(op.key)
      if (now !== null && now !== op.after && now !== hashFile(op.copy)) op.foreign = true
    }
    this.save()
  }

  /** Everything back, newest first. Can be repeated until it went through. */
  undo(log = () => {}) {
    this.step = 'rollback'
    this.data.state = 'rollingback'
    this.save()
    for (const op of [...this.ops].reverse()) {
      if (op.state === 'undone') continue
      this.hooks.at?.('rollback', 'begun')
      if (op.step === 'home') this.hooks.at?.('rollback', 'home')
      if (op.kind === 'rename') this.undoRename(op, log)
      else if (op.kind === 'mkdir') this.undoMkdir(op)
      else if (op.kind === 'file') this.undoFile(op, log)
      else if (op.kind === 'database') {
        op.state = 'undoing'
        this.save()
        this.undoDatabase(op, log)
      }
      this.hooks.at?.('rollback', 'mid')
      op.state = 'undone'
      this.save()
    }
    if (this.data.started) this.hooks.undoSince?.()
    this.data.state = 'rolledback'
    this.save()
  }

  undoRename(op, log) {
    guard(op.from, op.to)
    if (op.state === 'begun' && !this.happened(op)) return
    if (!exists(op.to)) {
      // Undone before, only the tick was missing. Anything else means someone took the folder away.
      if (!exists(op.from)) log(`cannot put back ${op.from}: ${op.to} is gone`)
      return
    }
    if (exists(op.from)) {
      if (op.ident && identity(op.from) === op.ident) return
      // An old program made the folder anew meanwhile. It is kept beside it.
      const beside = `${op.from}.made-during-move-${stamp()}`
      log(`${op.from} was made anew during the move, now ${beside}`)
      patiently(() => fs.renameSync(op.from, beside), 10_000)
    }
    fs.mkdirSync(path.dirname(op.from), { recursive: true })
    patiently(() => fs.renameSync(op.to, op.from), 10_000)
  }

  undoMkdir(op) {
    if (this.data.started) this.hooks.putBack?.(op.key)
    try {
      fs.rmdirSync(op.key)
    } catch {}
  }

  undoFile(op, log) {
    const now = hashFile(op.key)
    if (!op.existed) return this.restore(op)
    // The user removed it with the app since (a worktree with its links): a lone file of it would only be in the way.
    if (now === null && this.data.started && !op.external) return log(`${op.key} was deleted since, it stays away`)
    const before = fs.readFileSync(op.copy)
    if (now === hash(before)) return
    // Another program (a Claude session writes its settings itself) or the app wrote since: take back only our part.
    const foreign = op.foreign || (op.after ? now !== op.after : op.external || this.data.started)
    if (foreign && now !== null) {
      log(`${op.key} was changed by another program, only the paths go back`)
      if (this.hooks.undoText?.(op, before)) return
    }
    this.restore(op)
  }

  /** The copy back, byte for byte. */
  restore(op) {
    if (!op.existed) return removeFile(op.key)
    writeAtomic(op.key, fs.readFileSync(op.copy), { mode: op.mode, mtimeMs: op.mtimeMs })
  }

  undoDatabase(op, log) {
    const files = ['', '-wal', '-shm'].map(suffix => ({ file: op.key + suffix, copy: op.copies[suffix] }))
    // Once the app ran on it there is newer work inside: never put the old copy over that, turn the paths back.
    if (this.data.started) {
      log(`${op.key} was used since, only the paths go back`)
      this.hooks.undoDatabase(op.key)
      return
    }
    for (const { file, copy } of files) if (copy) copyFile(copy, `${file}.void-restore`)
    for (const { file } of files.slice(1)) patiently(() => removeFile(file), 10_000)
    for (const { file, copy } of files) {
      if (!copy) continue
      const { atimeMs, mtimeMs } = fs.statSync(copy)
      patiently(() => fs.renameSync(`${file}.void-restore`, file), 10_000)
      fs.utimesSync(file, atimeMs / 1000, (op.mtimes?.[file.slice(op.key.length)] ?? mtimeMs) / 1000)
    }
  }
}

module.exports = {
  Journal, MoveError, backupRoot, copyFile, copyTree, createMove, exists, forgetStarted, guard, hashFile, identity, isBusy, lstat, markStarted,
  patiently, pointerFile, readJson, readPointer, removeFile, removeTree, samePath, sleep, stamp, takeLock, updatePointer, wasStarted, writeAtomic, writeJson,
}
