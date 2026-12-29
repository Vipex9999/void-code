// Skills & Plugins: Void Code's own record and the one way anything is changed. The user's skills are the most
// valuable thing here, so every change goes through transaction():
//   1. What will happen is written into state.json first ("pending"), with all a reader needs to take it back.
//   2. The steps run one after the other. None of them deletes or overwrites a skill: a folder is moved, a link is
//      made or taken away, a text is replaced by one whose version before lies in blobs/.
//   3. One last write of state.json takes "pending" away and puts the new record in. That write is the moment the
//      change counts. If anything goes wrong before it, or the program ends, every step is taken back: at once, or with
//      recover() at the next start. Every step looks at the disk before it is taken back, so doing it twice is harmless.
//
//   <data>/state.json      { version, setup, skills, antigravity?, pending? }, see library.mjs and change.mjs
//   <data>/ledger.jsonl    one line per change: { id, at, kind, skill, … }; { cancel: <id> } takes one back
//   <data>/blobs/<sha256>  a SKILL.md, or a settings file of another program, as it was before a change
//   <data>/disabled/       skills that are switched off
//   <data>/archive/        skills the user put away
//   <data>/backup/copies/  a checked copy of every skill folder before it is moved for the first time
//   <data>/backup/<time>/  the originals of what was taken over into the library
//   <data>/backup/changed/ copies somebody worked on before an ended take-over was taken back
//   <data>/backup/updated/ skills as they were before a newer version took their place
//   <data>/staging/        copies being made; only ever copies, so what an ended run left there can go
//   <data>/looked-at/      skills from the net that somebody is looking at before installing them (install.mjs)
//   <data>/list/           the newest lists of skills to discover and of harmful ones (daily.mjs)
//   <data>/list/           the newest list of skills to install, and of harmful ones (catalog.mjs)
//
// Only one Void Code server works here: the one that holds the port of the extension host.
import crypto from 'node:crypto'
import nodeFs from 'node:fs/promises'
import path from 'node:path'

const RETRY = [20, 40, 80, 160, 320, 640]
const KEPT_FILES = 40
const CANNOT_SYNC = ['EINVAL', 'ENOTSUP', 'ENOSYS']
const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex')

/** JSON with the indentation, line ends and last line of `text`, the file as it was. */
function inTheStyleOf(text, value) {
  const indent = /^[ \t]+(?=")/m.exec(text ?? '')?.[0] ?? 2
  let out = JSON.stringify(value, null, text && !text.trim().includes('\n') && text.trim().length > 2 ? undefined : indent)
  if (text === null || text.trim() === '' || text.endsWith('\n')) out += '\n'
  if (text?.includes('\r\n')) out = out.replaceAll('\n', '\r\n')
  return (text?.startsWith('\uFEFF') ? '\uFEFF' : '') + out
}

/**
 * The changes of ledger.jsonl that count, oldest first: not those that were taken back, and not `pending`, the one
 * whose steps are still to be taken back. Half a line, left by an ended run, is none.
 */
export function ledgerLines(text, pending) {
  const lines = []
  for (const line of text.split('\n')) {
    try {
      const entry = JSON.parse(line)
      if (isObject(entry)) lines.push(entry)
    } catch {}
  }
  const cancelled = new Set(lines.map(line => line.cancel).filter(Boolean))
  return lines.filter(line => typeof line.id === 'string' && !cancelled.has(line.id) && line.id !== pending)
}

/**
 * What treeHash() of the store says about a folder with just these files, [{ path, sum }] with their SHA-256: so a skill
 * of the list can be told from the one on the disk without loading it.
 */
export function hashOfFiles(files) {
  const lines = new Set()
  for (const { path: file, sum } of files) {
    const parts = file.split('/')
    for (let depth = 1; depth < parts.length; depth++) lines.add(JSON.stringify([`/${parts.slice(0, depth).join('/')}`, 'folder']))
    lines.add(JSON.stringify([`/${file}`, 'file', sum]))
  }
  return sha256([...lines].sort().join('\n'))
}

/** An error the window has words for: `code` is what the answer says. */
export class SkillsError extends Error {
  constructor(code, detail) {
    super(detail ? `${code}: ${detail}` : code)
    this.code = code
  }
}

const CODES = { ENOENT: 'gone', EPERM: 'in-use', EACCES: 'in-use', EBUSY: 'in-use', EMFILE: 'in-use', ENFILE: 'in-use', ENOSPC: 'disk-full', EDQUOT: 'disk-full', EROFS: 'read-only', EEXIST: 'name-taken', ENOTEMPTY: 'name-taken', ENAMETOOLONG: 'name-too-long' }
export const codeOf = error => (error instanceof SkillsError ? error.code : (CODES[error?.code] ?? 'failed'))

/** `fs` and `retry` only ever differ in tests. */
export function createStore({ dir, fs = nodeFs, retry = RETRY, now = Date.now, log = line => console.error(`[void] skills: ${line}`) }) {
  const file = path.join(dir, 'state.json')
  const ledgerFile = path.join(dir, 'ledger.jsonl')
  const staging = path.join(dir, 'staging')
  /** What a step of another module does: name -> { do(step), undo(step) }; see claude.mjs. */
  const steps = {}

  // ---- the disk ----

  const there = async place => {
    try {
      return await fs.lstat(place)
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
      throw error
    }
  }
  /** Windows refuses while a virus scanner, the indexer or an editor has something open, often only for a moment. */
  async function patient(work) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await work()
      } catch (error) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= retry.length) throw error
        await new Promise(resolve => setTimeout(resolve, retry[attempt]))
      }
    }
  }
  const rename = (from, to) => patient(() => fs.rename(from, to))
  const unique = () => crypto.randomBytes(6).toString('hex')

  async function prepare(place, content, mode) {
    // Only for the user until it has the rights it should have: settings of other programs can hold keys.
    const handle = await fs.open(place, 'w', 0o600)
    try {
      await handle.writeFile(content)
      // On the disk, not only on its way there. Some network drives cannot.
      await handle.sync().catch(error => (CANNOT_SYNC.includes(error.code) ? null : Promise.reject(error)))
    } finally {
      await handle.close()
    }
    if (mode !== undefined) await fs.chmod(place, mode).catch(() => {})
  }

  /**
   * Writes a file completely or not at all, also when the power goes out: prepared in our own folder and put in place in
   * one step. `mode`: the rights it should have; `last`: a last look, which may throw, before it counts.
   */
  async function writeWhole(target, content, { mode, last = null } = {}) {
    await fs.mkdir(staging, { recursive: true })
    let prepared = path.join(staging, unique())
    try {
      await prepare(prepared, content, mode)
      await last?.()
      try {
        await rename(prepared, target)
      } catch (error) {
        if (error.code !== 'EXDEV') throw error
        // On another disk it has to be prepared beside the file.
        await fs.rm(prepared, { force: true })
        prepared = `${target}.void-tmp`
        await prepare(prepared, content, mode)
        await last?.()
        await rename(prepared, target)
      }
    } catch (error) {
      await fs.rm(prepared, { force: true }).catch(() => {})
      throw error
    }
  }

  const linkText = raw => raw.replace(/[\\/]+$/, '')

  /** One line for everything in a folder: names, contents, links and empty folders. */
  async function treeLines(folder) {
    const lines = []
    const walk = async (at, name) => {
      for (const entry of await fs.readdir(at, { withFileTypes: true })) {
        const [place, inner] = [path.join(at, entry.name), `${name}/${entry.name}`]
        if (entry.isSymbolicLink()) lines.push(JSON.stringify([inner, 'link', linkText(await fs.readlink(place))]))
        else if (entry.isDirectory()) lines.push(JSON.stringify([inner, 'folder'])) && (await walk(place, inner))
        else if (entry.isFile()) lines.push(JSON.stringify([inner, 'file', sha256(await fs.readFile(place))]))
        else throw new SkillsError('unsupported', inner)
      }
    }
    await walk(folder, '')
    return lines.sort()
  }
  /**
   * A checksum over all of that. `folder` may be a link to one. Throws when something in it cannot be read, so nothing
   * is ever called equal that was not looked at.
   */
  const treeHash = async folder => sha256((await treeLines(folder)).join('\n'))

  /** Copies a folder with its links as links and its files' times. `to` must not be there yet. */
  async function copyTree(from, to) {
    await fs.mkdir(to)
    for (const entry of await fs.readdir(from, { withFileTypes: true })) {
      const [a, b] = [path.join(from, entry.name), path.join(to, entry.name)]
      if (entry.isSymbolicLink()) await makeLink(await fs.readlink(a), b)
      else if (entry.isDirectory()) await copyTree(a, b)
      else if (entry.isFile()) {
        await fs.copyFile(a, b)
        const { atime, mtime } = await fs.lstat(a)
        await fs.utimes(b, atime, mtime).catch(() => {})
      } else throw new SkillsError('unsupported', entry.name)
    }
  }

  /** Whether a link in the folder would lead somewhere else, or nowhere, once the folder lies in another place. */
  async function hasLinksOut(folder) {
    const inside = place => {
      const relative = path.relative(folder, place)
      return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
    }
    const walk = async at => {
      for (const entry of await fs.readdir(at, { withFileTypes: true })) {
        const place = path.join(at, entry.name)
        if (entry.isDirectory() && (await walk(place))) return true
        if (!entry.isSymbolicLink()) continue
        const raw = await fs.readlink(place)
        if (path.isAbsolute(raw) === inside(path.resolve(at, raw))) return true
      }
      return false
    }
    return walk(folder)
  }

  /** On Windows a junction, which needs no special rights; it only leads to folders and only by a full path. */
  async function makeLink(raw, at) {
    let type = 'junction'
    if (process.platform === 'win32') {
      const target = await fs.stat(path.resolve(path.dirname(at), raw)).catch(() => null)
      if (target?.isFile()) type = 'file'
      else if (!path.isAbsolute(raw)) type = 'dir'
    }
    await patient(() => fs.symlink(raw, at, type))
  }

  /** A checked copy in staging: { folder, hash }. Changes nothing of the user's. */
  async function stage(from) {
    await fs.mkdir(staging, { recursive: true })
    const folder = path.join(staging, unique())
    const hash = await treeHash(from)
    await copyTree(from, folder)
    if ((await treeHash(folder)) !== hash) throw new SkillsError('changed', 'the skill changed while it was copied')
    return { folder, hash }
  }

  /** Keeps a copy of a skill folder as it is now, once for each content. Returns the checksum. */
  async function keepCopy(from, name) {
    const hash = await treeHash(from)
    const copies = path.join(dir, 'backup', 'copies')
    const kept = path.join(copies, `${name}-${hash.slice(0, 12)}`)
    if ((await there(kept)) && (await treeHash(kept)) === hash) return hash
    const copy = await stage(from)
    if (copy.hash !== hash) throw new SkillsError('changed', 'the skill changed while it was copied')
    await fs.mkdir(copies, { recursive: true })
    await rename(copy.folder, (await there(kept)) ? `${kept}-${unique()}` : kept)
    return hash
  }

  /** Keeps a text as it is now; returns its checksum, which is its name. */
  async function keepBlob(content) {
    const hash = sha256(content)
    const blob = path.join(dir, 'blobs', hash)
    if (await there(blob)) return hash
    await fs.mkdir(path.dirname(blob), { recursive: true })
    await writeWhole(blob, content)
    return hash
  }
  async function readBlob(hash) {
    const content = await fs.readFile(path.join(dir, 'blobs', hash))
    if (sha256(content) !== hash) throw new SkillsError('failed', `blob ${hash} is damaged`)
    return content
  }

  /** Originals that went to another disk but could not be removed at once: something still had them open. */
  let leftovers = []

  // Beside the place itself, under a name no agent takes for a skill.
  const beside = (place, what) => path.join(path.dirname(place), `.void-${what}-${path.basename(place)}`)

  /**
   * Moves a folder. On the same disk that is one step for the system. To another disk it is a checked copy, and only
   * then the original goes, first out of sight in one step and then for good. The mark ("copy") says that what lies at
   * `to` is that copy, not something of the user's that was there before.
   */
  async function move(from, to) {
    if (await there(to)) throw new SkillsError('name-taken', to)
    try {
      return await rename(from, to)
    } catch (error) {
      if (error.code !== 'EXDEV') throw error
    }
    const part = beside(to, 'part')
    await fs.rm(part, { recursive: true, force: true })
    const hash = await treeHash(from)
    await copyTree(from, part)
    if ((await treeHash(part)) !== hash || (await treeHash(from)) !== hash) throw new SkillsError('changed', 'the skill changed while it was moved')
    // The original is about to go, so the copy has to be on the disk and not only on its way there.
    await settleTree(part)
    await fs.writeFile(beside(to, 'copy'), hash)
    await rename(part, to)
    await rename(from, beside(from, 'moved'))
    await fs.rm(beside(to, 'copy'), { force: true })
    await fs.rm(beside(from, 'moved'), { recursive: true, force: true }).catch(() => leftovers.push(beside(from, 'moved')))
  }

  async function settleTree(folder) {
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      const place = path.join(folder, entry.name)
      if (entry.isDirectory()) await settleTree(place)
      if (!entry.isFile()) continue
      // A file only for reading cannot be opened for this on Windows.
      const handle = await fs.open(place, 'r+').catch(error => (['EPERM', 'EACCES'].includes(error.code) ? null : Promise.reject(error)))
      try {
        await handle?.sync()
      } catch (error) {
        if (!CANNOT_SYNC.includes(error.code)) throw error
      } finally {
        await handle?.close()
      }
    }
  }

  // ---- the steps, and how each is taken back ----

  // `partial`: can fail halfway, so it is taken back also when it was the one that failed. The others either happened
  // or found something of the user's in the way, which has to stay.
  Object.assign(steps, {
    mkdir: {
      do: ({ at }) => fs.mkdir(at),
      // Only when it is empty again.
      undo: ({ at }) => fs.rmdir(at).catch(() => {}),
    },
    link: {
      async do({ at, raw }) {
        if (await there(at)) throw new SkillsError('name-taken', at)
        await makeLink(raw, at)
      },
      async undo({ at, raw }) {
        if ((await there(at))?.isSymbolicLink() && linkText(await fs.readlink(at)) === linkText(raw)) await patient(() => fs.unlink(at))
      },
    },
    unlink: {
      async do({ at, raw }) {
        // Taken away is a link and nothing else; what it leads to stays where it is.
        if (!(await there(at))?.isSymbolicLink() || linkText(await fs.readlink(at)) !== linkText(raw)) throw new SkillsError('changed', at)
        await patient(() => fs.unlink(at))
      },
      async undo({ at, raw }) {
        if (await there(at)) return
        await fs.mkdir(path.dirname(at), { recursive: true })
        await makeLink(raw, at)
      },
    },
    move: {
      do: ({ from, to }) => move(from, to),
      async undo({ from, to, hash }) {
        const drop = place => fs.rm(place, { recursive: true, force: true })
        await drop(beside(to, 'part'))
        if (!(await there(from))) {
          let home = from
          if (path.dirname(from) === staging && (await there(to)) && (await treeHash(to)) !== hash) {
            // A copy that somebody has worked on since the program ended is no mere copy any more, and staging is emptied.
            home = path.join(dir, 'backup', 'changed', `${path.basename(to)}-${unique()}`)
            log(`${to} was changed before it could be taken back; kept in ${home}`)
          }
          // Its folder may be gone meanwhile; the skill comes back all the same.
          await fs.mkdir(path.dirname(home), { recursive: true })
          if (await there(to)) await move(to, home)
          else if (await there(beside(from, 'moved'))) await rename(beside(from, 'moved'), from)
        } else if ((await there(to)) && ((await there(beside(to, 'copy'))) || (await there(beside(from, 'copy'))))) {
          // Ended between the copy to another disk and taking the original away, on the way there or back.
          if ((await treeHash(to)) === (await treeHash(from))) await drop(to)
        }
        for (const place of [from, to]) await drop(beside(place, 'copy'))
        // What is left of an original that was going, only when all of it is in its place again.
        if (!(await there(from))) return
        for (const left of [beside(from, 'moved'), beside(to, 'moved')]) {
          if (!(await there(left))) continue
          const whole = new Set(await treeLines(from))
          if ((await treeLines(left)).every(line => whole.has(line))) await drop(left)
        }
      },
      partial: true,
    },
    /** One text instead of another. before, after: names in blobs/. */
    replace: {
      async do({ file: target, before, after }) {
        if (sha256(await fs.readFile(target)) !== before) throw new SkillsError('changed', target)
        await replaceFile(target, await readBlob(after))
      },
      async undo({ file: target, before, after }) {
        const content = await fs.readFile(target).catch(error => (error.code === 'ENOENT' ? null : Promise.reject(error)))
        if (content !== null && sha256(content) === after) await replaceFile(target, await readBlob(before))
      },
      partial: true,
    },
  })

  const replaceFile = async (target, content) => writeWhole(target, content, { mode: (await fs.stat(target)).mode })

  // ---- state.json ----

  /** The record as it is, without touching it: {} when there is none to be read. */
  async function peek() {
    try {
      const state = JSON.parse(await fs.readFile(file, 'utf8'))
      return isObject(state) ? state : {}
    } catch {
      return {}
    }
  }

  async function load() {
    let text = null
    try {
      text = await fs.readFile(file, 'utf8')
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    let state = null
    try {
      state = text === null ? {} : JSON.parse(text)
    } catch {}
    if (!isObject(state)) {
      // Kept for a look at it; the skills themselves are in their folders and show without a record.
      await rename(file, path.join(dir, `state.broken-${now()}.json`))
      state = {}
    }
    if (typeof state.version === 'number' && state.version > 1) throw new SkillsError('newer-version')
    return { ...state, version: 1, setup: isObject(state.setup) ? state.setup : {}, skills: isObject(state.skills) ? state.skills : {} }
  }

  async function save(state) {
    await fs.mkdir(dir, { recursive: true })
    await writeWhole(file, `${JSON.stringify(state, null, 2)}\n`)
  }

  // ---- other programs' JSON files ----

  /** Keeps another program's settings file as it was before Void Code changes it; the newest 40 stay. */
  async function keepFile(name, text) {
    const folder = path.join(dir, 'backup', 'files')
    const kept = (await fs.readdir(folder).catch(() => [])).filter(entry => entry.startsWith(`${name}-`)).sort()
    const hash = sha256(text).slice(0, 12)
    if (kept.at(-1)?.endsWith(hash)) return
    await fs.mkdir(folder, { recursive: true })
    // These files can hold keys, so only the user may read the copy.
    await writeWhole(path.join(folder, `${name}-${now()}-${hash}`), text, { mode: 0o600 })
    for (const old of kept.slice(0, Math.max(0, kept.length + 1 - KEPT_FILES))) await fs.rm(path.join(folder, old), { force: true }).catch(() => {})
  }

  /**
   * Changes a JSON file that belongs to another program, which may write it at any moment: read right before, only the
   * change itself put in, written in one step, looked at again. `change(value)` changes the parsed value and returns
   * whether there was anything to do. What is no plain JSON is never overwritten. Returns whether something was written.
   */
  async function editJson(target, change, { name = path.basename(target) } = {}) {
    let written = false
    for (let attempt = 0; attempt < 5; attempt++) {
      // Some keep their settings elsewhere and link to them; the link stays.
      const place = await fs.realpath(target).catch(() => target)
      const read = () => fs.readFile(place, 'utf8').catch(error => (error.code === 'ENOENT' ? null : Promise.reject(error)))
      const text = await read()
      let value = {}
      try {
        if (text !== null && text.trim() !== '') value = JSON.parse(text.replace(/^\uFEFF/, ''))
      } catch {
        throw new SkillsError('settings-unreadable', target)
      }
      if (!isObject(value)) throw new SkillsError('settings-unreadable', target)
      if (!change(value)) return written
      if (text !== null) await keepFile(name, text)
      const mode = text === null ? undefined : (await fs.stat(place)).mode
      try {
        await writeWhole(place, inTheStyleOf(text, value), {
          mode,
          async last() {
            if ((await read()) !== text) throw new SkillsError('changed', target)
          },
        })
        // Round once more: `change` finds nothing left to do, unless the program wrote its own version over it.
        written = true
      } catch (error) {
        if (!(error instanceof SkillsError) || error.code !== 'changed') throw error
      }
    }
    throw new SkillsError('settings-busy', target)
  }

  // ---- the ledger ----

  async function append(line) {
    await fs.mkdir(dir, { recursive: true })
    const before = await fs.readFile(ledgerFile).catch(error => (error.code === 'ENOENT' ? Buffer.alloc(0) : Promise.reject(error)))
    // A run that ended while writing left half a line: this one must not grow onto it.
    const start = before.length > 0 && before.at(-1) !== 10 ? '\n' : ''
    await fs.appendFile(ledgerFile, `${start}${JSON.stringify(line)}\n`)
  }

  /** Every change that counts, oldest first. */
  async function ledger() {
    const text = await fs.readFile(ledgerFile, 'utf8').catch(error => (error.code === 'ENOENT' ? '' : Promise.reject(error)))
    return ledgerLines(text, (await peek()).pending?.change)
  }

  // ---- one change ----

  /**
   * Takes back what `state.pending` names, last step first; `count`: only so many of its steps were begun. False when
   * something is still held open.
   */
  async function takeBack(count = Infinity) {
    const state = await load()
    if (!isObject(state.pending)) return true
    const { change } = state.pending
    const begun = (Array.isArray(state.pending.steps) ? state.pending.steps : []).slice(0, count)
    let complete = true
    for (const step of [...begun].reverse()) {
      try {
        await steps[step.do].undo(step)
      } catch (error) {
        complete = false
        log(`could not take back ${step.do} ${step.at ?? step.from ?? ''}: ${error.message}`)
      }
    }
    // Kept until it worked, so nothing is forgotten. Until then nothing else is changed.
    if (!complete) {
      if (count !== Infinity) await save({ ...state, pending: { ...state.pending, steps: begun } })
      return false
    }
    if (change) await append({ cancel: change })
    delete state.pending
    await save(state)
    return true
  }

  /**
   * Runs the steps and commits, or leaves everything as it was and throws. `commit(state)` changes the record;
   * `change` is the line for the ledger, which gets its id and time here. Returns that id.
   */
  async function transaction({ steps: planned, change = null, commit = () => {} }) {
    const state = await load()
    if (state.pending) throw new SkillsError('unfinished')
    const line = change ? { id: `${now().toString(36)}-${unique()}`, at: now(), ...change } : null
    state.pending = { at: now(), change: line?.id ?? null, steps: planned }
    let begun = 0
    try {
      await save(state)
      for (const step of planned) {
        if (steps[step.do].partial) begun++
        await steps[step.do].do(step)
        if (!steps[step.do].partial) begun++
      }
      if (line) await append(line)
      delete state.pending
      if (leftovers.length > 0) state.leftovers = [...(state.leftovers ?? []), ...leftovers.splice(0)]
      commit(state)
      await save(state)
    } catch (error) {
      if (codeOf(error) === 'failed') log(error.stack ?? String(error))
      await takeBack(begun).catch(failed => log(`not taken back yet: ${failed.message}`))
      throw error
    }
    return line?.id ?? null
  }

  /** Before the first change and at every start: finishes taking back what an ended run left. */
  async function recover() {
    if (!(await there(dir))) return true
    if (!(await takeBack())) return false
    const state = await peek()
    if (Array.isArray(state.leftovers)) {
      const still = []
      for (const place of state.leftovers.filter(place => typeof place === 'string' && path.basename(place).startsWith('.void-moved-'))) {
        await fs.rm(place, { recursive: true, force: true }).catch(() => still.push(place))
      }
      if (still.length > 0) state.leftovers = still
      else delete state.leftovers
      await save(state)
    }
    // Only copies are ever made here, never an original.
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {})
    return true
  }

  // ---- one after the other ----

  let last = Promise.resolve()
  /** Never two changes at a time, and nobody reads half of one. */
  function queue(work) {
    const run = last.then(work)
    last = run.catch(() => {})
    return run
  }

  return { dir, fs, steps, now, log, there, writeWhole, treeHash, hasLinksOut, stage, keepCopy, keepBlob, readBlob, keepFile, editJson, peek, load, save, append, ledger, transaction, recover, queue }
}
