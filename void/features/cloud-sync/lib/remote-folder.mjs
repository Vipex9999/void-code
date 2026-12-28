// Cloud Sync: a folder on this PC that another program keeps in sync (OneDrive, Google Drive, Dropbox, Syncthing), or a
// drive in the network. The interface and its errors are described in remote.mjs.
//
// Such a folder is slower and moodier than a disk: reading a file that is only in the cloud downloads it first, a sync
// client holds files open, and a network drive may be gone. Every wait for it blocks one of the four threads that all of
// Node's file work shares, and this runs inside the app's server. So never more than two of ours are on the way, however
// many remotes there are; one that does not come back keeps its place, also for the next run, and with both places lost
// everything else is refused at once.
import nodeFs from 'node:fs/promises'
import crypto from 'node:crypto'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { CloudSyncError, fail } from './crypto.mjs'
import { VAULT_FILE } from './vault.mjs'
import { checkedFolder, checkedPath, cloudError, isOurFolder, mostBytes, ROOT_FOLDER, TWIN_FOLDER } from './remote.mjs'

const AT_ONCE = 2
/** The folders we make are two deep; more is not ours, or a link in a circle. */
const DEPTH = 3
// "~….tmp" is a name that OneDrive, Dropbox and Google Drive leave alone. Renaming makes it a file they take.
const TEMPORARY = /^~.+\.[0-9a-f]{8}\.tmp$/
const LEFT_BEHIND_MS = 24 * 60 * 60_000
const LOCKED = new Set(['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY'])
// UNKNOWN is what Node makes of the errors Windows has for files that are only in the cloud.
const GONE = new Set(['UNKNOWN', 'EIO', 'ENOTCONN', 'ETIMEDOUT', 'EHOSTDOWN', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'ENXIO', 'ENODEV', 'ESTALE', 'EAGAIN', 'ECONNRESET', 'ENOENT', 'ENOTDIR'])
const PAUSES = [100, 200, 400, 800, 1500]

let running = 0, stuck = 0
const queue = []
const silent = () => cloudError('offline', 'the cloud folder does not answer')
function next() {
  while (queue.length > 0 && (running < AT_ONCE || stuck === AT_ONCE)) {
    const job = queue.shift()
    if (stuck === AT_ONCE) job.end(silent())
    else if (!job.over) job.run()
  }
}

function translated(error) {
  if (error instanceof CloudSyncError) return error
  // Only the code: Node's text names the whole path, and with it the user.
  const code = String(error?.code ?? error?.name ?? 'error')
  if (code === 'ENOSPC' || code === 'EDQUOT') return cloudError('full', `there is no space left for the cloud folder (${code})`)
  if (code === 'EBUSY' || code === 'ETXTBSY') return cloudError('busy', `another program holds a file of the cloud folder (${code})`)
  if (code === 'EPERM' || code === 'EACCES' || code === 'EROFS') return cloudError('forbidden', `the cloud folder does not let us read or write (${code})`)
  // One file that cannot be read must not keep the others from it.
  if (code === 'EISDIR') return cloudError('altered', 'there is a folder in the place of a file')
  if (GONE.has(code)) return cloudError('offline', `the cloud folder does not answer (${code})`)
  return cloudError('unexpected', `the cloud folder answers with ${code}`)
}

/**
 * @param {object} options
 * @param {string} options.folder     the folder the user chose; "Void Code" is made inside it
 * @param {AbortSignal} [options.signal]  ends everything, also what waits
 * @param {number} [options.timeoutMs]    without anything moving; for one file, also one that is downloaded first
 * @param {typeof nodeFs} [options.fs]    for tests, as is sleep
 * @returns {import('./remote.mjs')}
 */
export function createFolderRemote({ folder: chosen, signal, timeoutMs = 120_000, fs = nodeFs, sleep = ms => delay(ms) }) {
  if (typeof chosen !== 'string' || !path.isAbsolute(chosen)) fail('invalid', 'the cloud folder needs its full path')
  const folder = path.basename(chosen) === ROOT_FOLDER ? path.dirname(chosen) : chosen
  const root = path.join(folder, ROOT_FOLDER)
  const at = place => path.join(root, ...place.split('/'))

  /**
   * Runs work when it is its turn. `go()` in it says that something has moved, and stops one nobody waits for any more
   * before it changes something.
   */
  const inTurn = work => new Promise((resolve, reject) => {
    const stop = () => job.end(signal.reason)
    const job = {
      over: false,
      end(error, value) {
        if (job.over) return
        job.over = true
        signal?.removeEventListener('abort', stop)
        if (error) reject(error)
        else resolve(value)
      },
      async run() {
        running++
        let late = false
        // Goes on after a stop: a place that is lost has to be known, or whoever comes next would wait for ever.
        const timer = setTimeout(() => {
          late = true
          stuck++
          job.end(silent())
          next()
        }, timeoutMs)
        const go = () => {
          if (job.over) fail('offline', 'too late')
          timer.refresh()
        }
        try {
          job.end(null, await work(go))
        } catch (error) {
          job.end(translated(error))
        }
        clearTimeout(timer)
        running--
        if (late) stuck--
        next()
      },
    }
    if (signal?.aborted) return stop()
    signal?.addEventListener('abort', stop)
    queue.push(job)
    next()
  })

  /** Again while a virus scanner or the sync client holds the file, or while it is only in the cloud and that wakes up. */
  async function patiently(go, work) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await work()
      } catch (error) {
        const passes = LOCKED.has(error?.code) || error?.code === 'UNKNOWN' || error?.code === 'EIO'
        if (!passes || attempt === PAUSES.length) throw error
        await sleep(PAUSES[attempt])
        go()
      }
    }
  }

  /** Without this a drive that is not connected would look like an empty cloud. */
  async function isThere() {
    const found = await fs.stat(folder).catch(error => error?.code === 'ENOENT' || error?.code === 'ENOTDIR' ? null : Promise.reject(error))
    if (!found?.isDirectory()) fail('offline', 'the cloud folder is not there')
  }
  const orNull = async work => {
    try {
      return await work()
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      await isThere()
      return null
    }
  }

  const readWhole = (go, place) => patiently(go, () => orNull(async () => {
    const { size } = await fs.stat(at(place))
    if (size > mostBytes(place)) fail('too_large', `${place} is larger than a file of Cloud Sync can be`)
    return fs.readFile(at(place))
  }))
  const readStart = (go, place, length) => patiently(go, () => orNull(async () => {
    const handle = await fs.open(at(place), 'r')
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, 0)
      return buffer.subarray(0, bytesRead)
    } finally {
      await handle.close()
    }
  }))

  /** The whole file under a name nobody looks at, then into its place in one step. */
  async function put(go, place, bytes, exclusive) {
    await isThere()
    const target = at(place)
    await patiently(go, () => fs.mkdir(path.dirname(target), { recursive: true }))
    go()
    const temporary = path.join(path.dirname(target), `~${path.basename(target)}.${crypto.randomBytes(4).toString('hex')}.tmp`)
    try {
      await fs.writeFile(temporary, bytes, { flag: 'wx', flush: true })
      go()
      if (exclusive) {
        try {
          // Unlike a rename, a link never takes the place of a file that is there.
          await fs.link(temporary, target)
          return true
        } catch (error) {
          if (error?.code === 'EEXIST') return false
          // Not every drive knows links. Then a look before the rename has to do.
          if (await orNull(() => fs.stat(target))) return false
        }
      }
      await patiently(go, () => fs.rename(temporary, target))
      return true
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {})
    }
  }

  async function filesIn(go, place, depth) {
    const files = []
    const names = await orNull(() => fs.readdir(place === '' ? root : at(place)))
    for (const name of names ?? []) {
      go()
      const inside = place === '' ? name : `${place}/${name}`
      const file = path.join(root, ...inside.split('/'))
      // Not the kind readdir gives: it calls files that are only in the cloud links.
      const found = await fs.stat(file).catch(error => error?.code === 'ENOENT' ? null : Promise.reject(error))
      if (found?.isDirectory() && depth < DEPTH && isOurFolder(name)) files.push(...await filesIn(go, inside, depth + 1))
      if (!found?.isFile()) continue
      if (!TEMPORARY.test(name)) files.push({ path: inside, size: found.size })
      else if (Date.now() - found.mtimeMs > LEFT_BEHIND_MS) await fs.rm(file, { force: true }).catch(() => {})
    }
    return files
  }

  return {
    list: async (place = '') => inTurn(go => (checkedFolder(place), patiently(go, () => filesIn(go, place, 1)))),
    read: async (place, { length } = {}) => inTurn(go => (checkedPath(place), length === undefined ? readWhole(go, place) : readStart(go, place, length))),
    write: async (place, bytes) => { await inTurn(go => put(go, checkedPath(place), bytes, false)) },
    create: async (place, bytes) => inTurn(async go => {
      const there = await readWhole(go, checkedPath(place))
      if (there) return there.equals(bytes)
      return put(go, place, bytes, true)
    }),
    remove: async place => { await inTurn(go => patiently(go, () => orNull(() => fs.unlink(at(checkedPath(place)))))) },
    // Only one with our files in it: somebody may call a folder like that.
    twins: async () => {
      const isTwin = async place => (await Promise.all([VAULT_FILE, 'devices'].map(name => fs.stat(path.join(place, name)).catch(() => null)))).some(Boolean)
      return inTurn(async go => {
        const names = (await fs.readdir(folder)).filter(name => TWIN_FOLDER.test(name)).sort()
        const found = []
        for (const name of names) {
          go()
          if (await isTwin(path.join(folder, name))) found.push(name)
        }
        // Chosen itself, it would get another one of ours inside.
        const own = path.basename(folder)
        return TWIN_FOLDER.test(own) && await isTwin(folder) ? [own, ...found] : found
      }).catch(() => [])
    },
    close() {},
  }
}
