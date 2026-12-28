// Skills & Plugins: once a day the newer list of skills and the newer list of harmful ones, from a branch of Void Code's
// own repository that .github/workflows/skills-catalog.yml keeps up to date.
//
//   <data>/list/skills.json, revoked.json   the last answers, byte for byte as they came
//   <data>/list/asked.json                  { version, next, etags: { "<file>": … } }: when to ask again
//
// A question for two files and nothing else: not who asks, not what is installed, not what was searched for. What comes
// is read as if a stranger had written it (readCatalog, readRevoked), counts only when it is newer than what is known,
// and can never take anything off the list of harmful skills the app came with. While there is no connection, or no such
// branch, the lists from before stay.
import path from 'node:path'
import { readCatalog } from './catalog.mjs'
import { readRevoked } from './revoked.mjs'

const BRANCH = 'Vipex9999/void-code/skills-catalog'
const FILES = {
  'revoked.json': { limit: 4 * 1024 * 1024, read: readRevoked },
  'skills.json': { limit: 16 * 1024 * 1024, read: readCatalog },
}
const HOUR = 60 * 60_000
/** After an answer, and after a question nobody answered. */
const PAUSE = { answered: 24 * HOUR, failed: HOUR }

/**
 * `onList(list)` and `onRevoked(list)` get every list that is newer than the one before. `now` and `branch` differ in
 * tests and trials.
 */
export function createDaily({ store, fetcher, onList, onRevoked, branch = BRANCH, now = Date.now }) {
  const folder = path.join(store.dir, 'list')
  const hand = { 'skills.json': onList, 'revoked.json': onRevoked }
  /** When the newest list of each kind that counts was made. */
  const known = {}
  let asked = { next: 0, etags: {} }
  let running = null

  const parse = (name, body) => {
    try {
      return FILES[name].read(JSON.parse(body.toString('utf8')), now())
    } catch {
      return null
    }
  }
  /** Whether it was taken: only a list that is one, and is newer than the last. */
  function take(name, list) {
    if (!list || list.at <= (known[name] ?? 0)) return false
    known[name] = list.at
    hand[name](list)
    return true
  }

  /** What came the last time. A file that is damaged or missing is asked for as if there never had been one. */
  async function start() {
    try {
      const saved = JSON.parse(await store.fs.readFile(path.join(folder, 'asked.json'), 'utf8'))
      // A clock that was wrong once must not keep it from asking for years.
      if (Number.isSafeInteger(saved.next) && saved.next <= now() + PAUSE.answered) asked.next = saved.next
      for (const name of Object.keys(FILES)) if (typeof saved.etags?.[name] === 'string') asked.etags[name] = saved.etags[name]
    } catch {}
    for (const name of Object.keys(FILES)) {
      const list = parse(name, await store.fs.readFile(path.join(folder, name)).catch(() => Buffer.alloc(0)))
      if (list) take(name, list)
      else {
        delete asked.etags[name]
        asked.next = 0
      }
    }
  }

  async function ask() {
    let failed = false
    let changed = false
    for (const [name, { limit }] of Object.entries(FILES)) {
      try {
        const { status, etag, body } = await fetcher.own(`${branch}/${name}`, { limit, etag: asked.etags[name] ?? null })
        if (status === 304) continue
        const list = parse(name, body)
        if (!list) throw new Error('not a list')
        // An older one is not kept either, or it would be what counts after the next start.
        if (!take(name, list)) continue
        changed = true
        await store.queue(async () => {
          await store.fs.mkdir(folder, { recursive: true })
          await store.writeWhole(path.join(folder, name), body)
        })
        if (etag) asked.etags[name] = etag
        else delete asked.etags[name]
      } catch (error) {
        // No such branch: that is an answer, and tomorrow is soon enough.
        if (error.code !== 'not-on-github') failed = true
        store.log(`${name}: ${error.message}`)
      }
    }
    asked.next = now() + (failed ? PAUSE.failed : PAUSE.answered)
    await store
      .queue(async () => {
        await store.fs.mkdir(folder, { recursive: true })
        await store.writeWhole(path.join(folder, 'asked.json'), `${JSON.stringify({ version: 1, ...asked })}\n`)
      })
      .catch(error => store.log(`asked.json: ${error.message}`))
    return changed
  }

  return {
    start,
    /** Asks when it is time to; whether anything is new. Never throws. */
    refresh() {
      if (now() < asked.next) return Promise.resolve(false)
      running ??= ask().finally(() => (running = null))
      return running
    },
  }
}
