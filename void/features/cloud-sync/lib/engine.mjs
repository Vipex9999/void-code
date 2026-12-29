// Cloud Sync: a run from its start to its report. Saving takes what is new here into the cloud, fetching brings in what
// is new there, and both can stop at any moment: the next run finds out by itself where things are.
//
//   save    look at the threads (look.mjs) → contents up (pack.mjs) → the manifest last
//   fetch   read the manifests → look → decide and bring in, a thread after the ones it needs (bring.mjs)
//   sync    fetch, then save
//
// One run at a time. This module knows no page and no switch: whoever starts it hands over the bridge into the server,
// what it needs to know of this PC (`host`), and listens to `onEvent`. Nothing here ever writes a password, a key, an
// address or a title into a log.
//
// Errors of connect() and disconnect() are thrown; a run always ends with its report (report.mjs), whose `error` is the
// code of what ended it: those of remote.mjs, vault.mjs and secrets.mjs, and
//   not_connected         no cloud is set up on this PC
//   vault_missing         the cloud is there, but vault.json is not: another folder, or it has not arrived yet
//   no_space_for_backup   too little space for the copy of the database before the first fetch (options.withoutBackup)
//   disk_full             no space left on this PC
//   password_unsure       the cloud was gone while a new password was written: the next run says which one counts
//   more_came             another PC has saved since anybody looked what a new start would throw away
//   running               another run is not over yet (thrown)
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { heldChanges, loadOwed, noteUnmet, owes, readFormerNotes, reportFiles, withOwed } from './owed.mjs'
import { backUp, tidyBackups } from './backups.mjs'
import { blobPath } from './blobs.mjs'
import { decide, deleteAgain, finishRest, NotNow, reasonOf, settle, settleRest, settleWithSources } from './bring.mjs'
import { CloudSyncError, deriveKeys, fail } from './crypto.mjs'
import { lineIn, notesOf, withNotes } from './lines.mjs'
import { advance, forgetCloud, isHere, isKnown, lookAtAll, markSeen, note } from './look.mjs'
import { newestManifest, nextNumber, openManifest, outdatedManifests, manifestPath, parseManifestPath, sealManifest } from './manifest.mjs'
import { cloudProject, collect, sizeOf, takeOut, upload } from './pack.mjs'
import { samePath } from './paths.mjs'
import { describeProject, suggestFolders } from './projects.mjs'
import { pausing, placeVault, twice } from './remote.mjs'
import { createFolderRemote } from './remote-folder.mjs'
import { createWebdavRemote } from './remote-webdav.mjs'
import { createReport } from './report.mjs'
import { createSecrets } from './secrets.mjs'
import { disconnect as takeBackPassword } from './login-nextcloud.mjs'
import { openState } from './state.mjs'
import { changePassword, createVault, openVault, readVault, VAULT_FILE, verifyVault } from './vault.mjs'
import { copyClock, short } from './versions.mjs'

const STAGING = 'staging'
/** A long first save shows the other PCs what is there already. */
const MANIFEST_EVERY_MS = 5 * 60_000
const ATTEMPTS = 3
const TURN_MS = 15
const REMOVALS_AT_ONCE = 8
/** Nobody waits longer for a Nextcloud that does not answer. */
const TAKE_BACK_MS = 15_000

/** What ends a whole run. Everything else concerns one thread, and the others go on. */
const ENDS = new Set(['offline', 'busy', 'full', 'denied', 'forbidden', 'no_cloud', 'certificate', 'insecure', 'insecure_local', 'redirected', 'expired', 'unexpected', 'no_space_for_backup'])
const DAMAGED = new Set(['altered', 'swapped', 'not_ours', 'other_vault', 'unsafe_path', 'rolled_back', 'invalid'])
/** After one of these a cloud has surely kept the file it had; after anything else a write may still arrive. */
const REFUSED = new Set(['full', 'denied', 'forbidden', 'too_large'])
const isDiskFull = error => ['ENOSPC', 'EDQUOT'].includes(error?.code) || error?.errcode === 13

/** Why one thread is left out, or null when the error is not its own. */
function skipReason(error) {
  const refused = reasonOf(error)
  if (refused) return refused
  if (isDiskFull(error)) return null
  if (!(error instanceof CloudSyncError)) {
    if (process.env.VOID_TEST_CLOUD_SYNC) console.error(error)
    return { reason: 'unexpected', detail: typeof error?.code === 'string' ? error.code : null }
  }
  if (ENDS.has(error.code)) return null
  return { reason: error.code === 'truncated' ? 'waiting' : DAMAGED.has(error.code) ? 'damaged' : error.code, detail: null }
}
const codeOf = error => isDiskFull(error) ? 'disk_full' : ['CloudSyncError', 'SecretsError'].includes(error?.name) ? error.code : 'unexpected'

/** What the page may say about the cloud. */
const kindOf = access => access.login ? 'nextcloud' : access.kind

/** A way into a cloud from what connect() was given. */
export const openAccess = (access, signal) => access.kind === 'folder' ? createFolderRemote({ folder: access.folder, signal })
  : access.kind === 'webdav' ? createWebdavRemote({ address: access.address, name: access.name, password: access.password, localHttp: access.localHttp === true, signal })
    : fail('invalid', 'not a kind of cloud')

/**
 * @param {object} options
 * @param {string} options.dir       the extension's data folder
 * @param {object} options.bridge    globalThis[Symbol.for('void.cloud-sync.v1')] of the server
 * @param {() => object|Promise<object>} options.host  { attachments, scratchRoot, scratchRoots?, projectsRoot, accounts: [{ id, driver, enabled, configDir? }] }:
 *   folders and agent accounts of this PC (host() of the bridge), asked for at the start of each run. configDir: only for Claude
 * @param {(event: object) => void} [options.onEvent]
 *   { type: 'progress', kind, phase, done, total, bytes, title } and { type: 'end', report }
 * @param {'de'|'en'|(() => 'de'|'en')} [options.language]  only for the name of a copy
 * @param {(login: object) => Promise<boolean>} [options.takeBack]  ends the app password of a Nextcloud (login-nextcloud.mjs)
 * @param {(name: string) => void} [options.at]  for tests: throws where the PC goes off
 */
export function createEngine({ dir, bridge, host, secrets = createSecrets({ dir }), openRemote = openAccess, now = Date.now, onEvent = () => {}, language = 'en', at = () => {}, patience = {}, statfs, takeBack = takeBackPassword }) {
  const state = openState(dir)
  let active = null, stored = null, closing = false

  const device = () => {
    const known = state.get('device')
    if (known) return known
    const made = { id: crypto.randomBytes(16).toString('hex'), name: 'PC' }
    state.set('device', made)
    return made
  }
  async function loadAccess() {
    stored ??= await secrets.load()
    if (!stored) fail('not_connected', 'no cloud is set up on this PC')
    return stored
  }

  /** Notes how the run stands that is begun, for whoever goes on with it after a restart. */
  const mark = change => {
    const run = state.begun('run')
    if (run) state.begin('run', { ...run, ...change })
  }

  // ---- one at a time ----

  async function alone(kind, work) {
    if (active || closing) fail('running', 'another run is not over yet')
    const controller = new AbortController()
    const mine = active = { kind, controller, paused: null, progress: { phase: null, done: 0, total: 0, bytes: 0, title: null } }
    mine.over = Promise.resolve().then(() => work(controller.signal, mine)).finally(() => { active = null })
    return mine.over
  }

  /** What one run works with, and its end. */
  const perform = (kind, options, work, { connected = true, marked = true } = {}) => alone(kind, async (signal, mine) => {
    // One that was cut off counts on from where it was: nobody has read yet what it had done. After an error that has been
    // said, only the same run once more.
    const open = marked ? state.begun('run') : null
    const goesOn = open !== null && (open.kind === kind || !open.failed)
    if (marked && !goesOn) state.finishAll('done:')
    const report = createReport(kind, now(), {
      before: goesOn ? state.allBegun().filter(({ name }) => name.startsWith('done:')).map(({ value }) => value) : [],
      // Also what a look finds that a run before it had brought in.
      onDone: item => { if (state.begun('run')) state.begin(`done:${item.what}:${item.thread}`, item) },
    })
    mine.marked = marked
    let dead = null, backedUp = null, turn = performance.now()
    const emit = () => onEvent({ type: 'progress', kind, ...mine.progress })
    const run = {
      bridge, state, signal, report, marked, vaultFile: null, language: typeof language === 'function' ? language() : language, options, now, count: 0,
      host: null, device: device(), staging: path.join(dir, STAGING, crypto.randomBytes(6).toString('hex')),
      have: new Map(), sure: new Set(), cloud: new Map(), cloudProjects: new Map(Object.entries(state.get('projects', {}))),
      patience: { signal, ...patience },
      at(name) {
        try {
          at(name)
        } catch (error) {
          dead = error
          throw error
        }
      },
      over: () => signal.aborted || dead !== null,
      /** Where a run can be stopped. The server lives in this process and gets its turn as well. */
      async pace() {
        if (performance.now() - turn > TURN_MS) {
          await setImmediate()
          turn = performance.now()
        }
        signal.throwIfAborted()
        while (mine.paused && !signal.aborted) await mine.paused.promise
        signal.throwIfAborted()
      },
      tick(bytes) {
        mine.progress.bytes += bytes
        emit()
      },
      progress(phase, done, total, title = null) {
        Object.assign(mine.progress, { phase, done, total, title })
        emit()
      },
      /** Before the first thread from elsewhere comes in: a copy of the database. Once for each PC. */
      beforeWriting: () => backedUp ??= (async () => {
        if (state.get('backup') || options.withoutBackup || run.listed.size === 0) return
        run.progress('backup', 0, 1)
        state.set('backup', { file: await backUp(bridge, dir, { now: now(), signal, ...(statfs ? { statfs } : {}) }), at: now() })
      })(),
    }
    try {
      if (state.replaced && !state.get('told')) report.warn('state_replaced')
      state.set('told', true)
      run.host = await host()
      // A folder made while threads without a project had another place is still one of ours.
      const roots = [...run.host.scratchRoots ?? [], run.host.scratchRoot, ...state.get('scratchRoots', [])]
      run.host = { ...run.host, scratchRoots: roots.filter((root, i) => roots.findIndex(other => samePath(other, root)) === i).slice(0, 20) }
      state.set('scratchRoots', run.host.scratchRoots)
      if (marked) state.begin('run', { kind, threads: options.threads ?? null, ...(options.withoutBackup ? { withoutBackup: true } : {}), ...(options.tries ? { tries: options.tries } : {}) })
      await fs.promises.rm(path.join(dir, STAGING), { recursive: true, force: true })
      await fs.promises.mkdir(run.staging, { recursive: true, mode: 0o700 })
      if (connected) await openCloud(run)
      await work(run)
      report.end = 'done'
    } catch (error) {
      if (dead) throw dead
      report.end = signal.aborted ? 'cancelled' : 'failed'
      if (!signal.aborted) report.error = codeOf(error)
      if (report.error === 'unexpected' && process.env.VOID_TEST_CLOUD_SYNC) console.error(error)
    } finally {
      run.remote?.close()
      if (!dead) await fs.promises.rm(path.join(dir, STAGING), { recursive: true, force: true }).catch(() => {})
    }
    report.endedAt = now()
    report.bytes = mine.progress.bytes
    // Void Code ends or Cloud Sync is switched off: nobody has stopped this run, so it goes on next time.
    if (marked && !(closing && report.end === 'cancelled')) {
      // One that failed on its way is still open: whoever has the connection back goes on with it.
      if (report.end !== 'failed') {
        state.finish('run')
        state.finishAll('done:')
      } else mark({ failed: report.error, paused: undefined, tries: undefined })
      state.set('report', report)
      if (run.vaultFile) {
        state.set('vaultFile', run.vaultFile)
        state.finish('password')
      }
    }
    onEvent({ type: 'end', report })
    return report
  })

  // ---- the cloud ----

  /** Every login of a Nextcloud has a password of its own. One nobody uses any more is taken back there too. */
  async function forgetLogin(access) {
    if (!access?.login) return null
    // Without a connection the user can still do it, in the settings of the Nextcloud.
    return takeBack({ address: access.login, name: access.name, password: access.password, localHttp: access.localHttp === true, signal: AbortSignal.timeout(TAKE_BACK_MS) }).then(done => done === true, () => false)
  }

  /** vault.json, as the key this PC has knows it. @returns {Promise<{ file: Buffer, doc: object }>} */
  async function readOwnVault(remote, key, wait) {
    const read = async () => {
      const file = await remote.read(VAULT_FILE)
      return file ? { file, doc: verifyVault(file, key) } : fail('vault_missing', 'vault.json is not there')
    }
    try {
      return await twice(read, wait)
    } catch (error) {
      // Broken or gone, and a new password was on its way: that was us, and what we wanted to write is still here.
      const begun = state.begun('password')
      if (!begun || !['truncated', 'altered', 'not_ours', 'vault_missing'].includes(error?.code)) throw error
      if (error.code === 'vault_missing' && !(await remote.list('devices')).some(({ path: place }) => parseManifestPath(place)?.device === device().id)) throw error
      await pausing(wait.signal)(wait.pause ?? 3000)
      return read().catch(async () => {
        await remote.write(VAULT_FILE, Buffer.from(begun.file, 'base64'))
        return read()
      })
    }
  }
  const keyOf = vault => ({ id: vault.id, dataKey: Buffer.from(vault.dataKey, 'base64'), revision: vault.revision })
  /** Whether this PC has the key of a vault.json already, whatever password it has by now. */
  async function isMine(file) {
    const vault = (stored ?? await secrets.load().catch(() => null))?.vault
    try {
      return Boolean(vault && verifyVault(file, { ...keyOf(vault), revision: 1 }))
    } catch {
      return false
    }
  }

  /** What the page says of the cloud's folder: others beside it that carry its name, so that the PCs may not meet. */
  async function noteTwins(remote) {
    const twins = await remote.twins?.() ?? []
    if (JSON.stringify(state.get('twins', [])) !== JSON.stringify(twins)) state.set('twins', twins)
  }

  async function openCloud(run) {
    const { vault, access } = await loadAccess()
    run.remote = openRemote(access, run.signal)
    const key = keyOf(vault)
    // Alone and before everything else: a password that is refused must go out only once, or the server locks us out.
    const { file, doc } = await readOwnVault(run.remote, key, run.patience)
    if (run.marked) {
      // Another PC has set another password, or we have and never heard how that ended. Settled with the report.
      run.vaultFile = hashOf(file)
      const known = state.get('vaultFile'), begun = state.begun('password')
      if (begun && run.vaultFile === hashOf(Buffer.from(begun.file, 'base64'))) run.report.warn('password_new')
      else if (begun && run.vaultFile === begun.before) run.report.warn('password_old')
      else if (begun || known && known !== run.vaultFile) run.report.warn('password_changed')
    }
    await noteTwins(run.remote)
    if (doc.revision > vault.revision) {
      stored = { access, vault: { ...vault, revision: doc.revision } }
      await secrets.save(stored)
    }
    run.keys = deriveKeys(key.id, key.dataKey)
    // The notes do not know it when they are new ones, or when the power went while the cloud was connected.
    const { name = run.device.name } = stored
    if (state.get('vault') === key.id && run.device.name === name) return
    run.device = { ...run.device, name }
    state.atomically(() => {
      state.set('vault', key.id)
      state.set('device', run.device)
      state.set('cloud', { kind: kindOf(access) })
    })
  }

  /** Whether this PC is still the only one that writes under its id, and which manifests there are. */
  async function identify(run, numbers) {
    const last = state.get('manifest', { number: 0, hash: null })
    const read = number => run.remote.read(manifestPath(run.device.id, number))
    let theirs = null, reused = false
    try {
      nextNumber(numbers, last.number)
      if (last.number > 0) {
        const file = numbers.includes(last.number) ? await read(last.number) : null
        // Not there, cut off or damaged: it is written again under the next number, with everything it needs.
        run.again = file === null || hashOf(file) !== last.hash
        if (file && run.again) {
          theirs = await openManifest(file, { device: run.device.id, number: last.number }, run.keys).catch(error => error instanceof CloudSyncError ? null : Promise.reject(error))
          reused = theirs !== null
        }
      }
    } catch (error) {
      if (error?.code !== 'device_reused') throw error
      reused = true
      theirs = (await newestManifest({ device: run.device.id, numbers, load: place => run.remote.read(place) }, run.keys).catch(error => ENDS.has(error?.code) ? Promise.reject(error) : { manifest: null })).manifest
    }
    run.numbers = numbers
    if (!reused) return
    // Another disk with the same notes writes too, or this one was set back. Whatever the other one has not seen of us
    // counts from one again, under a new id: it can only become a copy too many, never one too few.
    const old = run.device.id
    const packs = new Map((theirs?.packages ?? []).map(pack => [pack.id, pack]))
    run.device = { ...run.device, id: crypto.randomBytes(16).toString('hex') }
    run.numbers = []
    run.again = true
    state.atomically(() => {
      state.set('device', run.device)
      state.set('manifest', { number: 0, hash: null })
      for (const st of state.threads()) {
        if (!isKnown(st) || !(old in st.clock)) continue
        const pack = packs.get(st.id)
        const seen = st.sent && pack && (pack.fingerprint === st.fingerprint || pack.info.past?.includes(short(st.fingerprint)))
        const { [old]: _, ...rest } = st.clock
        state.putThread(st.id, seen ? { highest: 0 } : { clock: { ...rest, [run.device.id]: 1 }, highest: 1 })
      }
    })
    run.report.warn('device_reused')
  }

  /**
   * The newest manifest of every PC. `others`: also read those of the others.
   * @returns {Promise<Map<string, number[]>>}  the numbers of the manifests there are, for readOthers()
   */
  async function readCloud(run, { others = true } = {}) {
    const numbers = new Map()
    for (const { path: place } of await run.remote.list('devices')) {
      const found = parseManifestPath(place)
      if (found) numbers.set(found.device, [...numbers.get(found.device) ?? [], found.number])
    }
    // What a new start may throw away is what somebody could have read of here (connect).
    if (others) state.set('looked', Object.fromEntries([...numbers].map(([id, list]) => [id, Math.max(...list)])))
    await identify(run, numbers.get(run.device.id) ?? [])
    run.at('identified')
    if (others) await readOthers(run, numbers)
    return numbers
  }

  async function readOthers(run, numbers) {
    const names = state.get('devices', {}), older = new Map()
    let done = 0
    for (const [id, list] of numbers) {
      run.progress('read', done++, numbers.size)
      if (id === run.device.id) continue
      await run.pace()
      try {
        const { manifest, waiting } = await twice(() => newestManifest({ device: id, numbers: list, lastSeen: state.seen(id), load: place => run.remote.read(place) }, run.keys), run.patience)
        if (waiting) run.report.warn('device_waiting', { device: manifest?.device.name ?? names[id] ?? null })
        if (!manifest) continue
        state.putSeen(id, manifest.number)
        names[id] = manifest.device.name
        for (const project of manifest.projects) run.cloudProjects.set(project.id, project)
        for (const entry of manifest.packages) {
          const { clock, fingerprint, info } = entry
          const unmarked = entry.parts.filter(part => part.role === 'file' && !part.via && !lineIn(part))
          if (unmarked.length > 0) older.set(id, [...older.get(id) ?? [], ...info.by?.id === id ? unmarked : []])
          run.cloud.set(entry.id, [...run.cloud.get(entry.id) ?? [], { clock, fingerprint, info: { ...info, by: info.by ?? { id, name: manifest.device.name } }, entry, writtenAt: manifest.writtenAt }])
        }
      } catch (error) {
        if (!(error instanceof CloudSyncError) || ENDS.has(error.code)) throw error
        // This vault was looked at a moment ago, so this comes from before somebody started anew. Nobody can read it any
        // more, and nobody is behind it who could save there again.
        if (error.code === 'other_vault') continue
        // One PC that cannot be read must not keep the others from it.
        run.report.warn(`device_${error.code === 'too_new' || error.code === 'rolled_back' ? error.code : 'damaged'}`, { device: names[id] ?? null })
      }
    }
    // An older Void Code does not say where a file comes from. When only one PC still has it, what it sends as its own
    // surely lay there, and what it sends next was made from that (lines.mjs). Between two of them nobody can tell.
    if (older.size === 1) for (const [id, parts] of older) for (const part of parts) part.via = id
    state.set('devices', names)
    state.set('projects', Object.fromEntries(run.cloudProjects))
  }

  /** What lay in the cloud when this PC started anew there: nobody has its key any more, and it only takes up space. */
  async function removeOld(run) {
    const old = state.get('old')
    if (!old) return
    if (old.vault === state.get('vault')) {
      let done = 0
      const rest = [...old.files], next = async () => {
        for (let place; (place = rest.shift()) !== undefined;) {
          await run.pace()
          run.progress('read', done++, old.files.length)
          try {
            await run.remote.remove(place)
          } catch (error) {
            // One that stays does no harm, for example one another user of a shared drive has put there.
            if (error instanceof CloudSyncError && (!ENDS.has(error.code) || error.code === 'forbidden' || error.code === 'unexpected')) continue
            throw error
          }
        }
      }
      // Whatever ends one of them ends them all: nothing goes on behind a run that is over.
      await Promise.all(Array.from({ length: REMOVALS_AT_ONCE }, () => next().catch(error => {
        rest.length = 0
        throw error
      })))
      run.at('old:removed')
    }
    state.set('old', null)
  }

  const isSelected = info => {
    const { projects } = state.get('selection', { all: true })
    return projects === undefined || projects.includes(info.project ?? null)
  }

  // ---- look ----

  async function look(run) {
    readFormerNotes(state)
    await lookAtAll(run)
    for (const { name } of state.allBegun()) {
      const [what, id] = [name.slice(0, name.indexOf(':')), name.slice(name.indexOf(':') + 1)]
      if (what === 'import' && !run.listed.has(id)) state.finish(name)
      if (what === 'more') {
        if (!isHere(run, id)) state.finish(name)
        else if (!run.refused.has(id)) await settleRest(run, id)
      }
      if (what === 'again') await deleteAgain(run, id)
    }
    run.at('looked')
  }

  // ---- fetch ----

  /** What this PC itself has in the cloud and its database does not, when that was set back: maybe no other PC has it. */
  function addOwn(run) {
    for (const { id, entry, lost, deleted } of state.threads()) {
      if (!entry || entry.info.deleted || deleted || run.cloud.has(id) || !(lost || !run.listed.has(id))) continue
      run.cloud.set(id, [{ clock: entry.clock, fingerprint: entry.fingerprint, info: entry.info, entry, writtenAt: null }])
    }
  }

  /** Those that are needed come along and first. @returns {{ ids: string[], needed: Set<string> }} */
  function inOrder(run, wanted) {
    const ids = [], needed = new Set(), seen = new Set()
    const add = id => {
      if (seen.has(id)) return
      seen.add(id)
      const packs = run.cloud.get(id) ?? []
      for (const { entry } of packs) for (const need of entry.needs) {
        needed.add(need)
        add(need)
      }
      // What it still has to read may follow, but it has to come.
      ids.push(id)
      for (const { info } of packs) for (const later of info.awaits ?? []) add(later)
    }
    wanted.forEach(add)
    return { ids: ids.filter(id => run.cloud.has(id)), needed }
  }

  async function fetchAll(run) {
    await readCloud(run)
    await look(run)
    addOwn(run)
    await tidyBackups(dir, now())
    const late = new Map()
    for (const id of new Set([...state.allBegun().filter(({ name }) => name.startsWith('rest:')).map(({ name }) => name.slice(5)), ...state.threads().filter(owes).map(({ id }) => id)])) {
      await run.pace()
      try {
        await finishRest(run, id)
      } catch (error) {
        const why = skipReason(error)
        if (run.over() || !why) throw error
        late.set(id, why)
      }
    }
    const explicit = run.options.threads ? new Set(run.options.threads) : null
    const wanted = explicit ? [...explicit] : [...run.cloud].filter(([, versions]) => versions.some(({ info }) => isSelected(info))).map(([id]) => id)
    const { ids, needed } = inOrder(run, wanted)
    let left = ids, done = 0
    // A fork may need a copy that is only made for a later one.
    for (let round = 1; left.length > 0; round++) {
      const again = []
      let moved = false
      for (const id of left) {
        await run.pace()
        const { info } = run.cloud.get(id)[0]
        run.progress('fetch', done, ids.length, info.title ?? null)
        try {
          const { kind } = await settle(run, id, { explicit: explicit?.has(id) === true, needed: needed.has(id) })
          moved ||= !['nothing', 'keep'].includes(kind)
        } catch (error) {
          if (run.over()) throw error
          const why = skipReason(error)
          if (!why) throw error
          if (why.reason === 'source_missing') again.push({ id, info })
          else if (why.reason !== 'deleted') skip(run, id, info, why)
        }
        done++
        run.at('settled')
      }
      if (!moved || again.length === 0) {
        for (const { id, info } of again) await fetchWithSources(run, id, info, { explicit: explicit?.has(id) === true, needed: needed.has(id) })
        break
      }
      left = again.map(({ id }) => id)
      done -= left.length
    }
    // Not when a newer version has come in meanwhile and all of its files with it.
    for (const [id, why] of late) if (isHere(run, id) && owes(state.thread(id))) skip(run, id, state.thread(id).info, why)
    await markSeen(run)
    run.progress('fetch', ids.length, ids.length)
  }

  /** When nothing else that comes in brings what a fork shows. */
  async function fetchWithSources(run, id, info, options) {
    try {
      const { ids } = inOrder(run, [id])
      await settleWithSources(run, id, ids.slice(0, ids.indexOf(id)), options)
    } catch (error) {
      if (run.over() || !skipReason(error)) throw error
      skip(run, id, info, skipReason(error))
    }
  }

  const skip = (run, id, info, { reason, detail, other = null, names }) => {
    run.report.add('skipped', {
      // Some details are what went wrong in the words of JSON.parse, which quote what they stumbled over.
      thread: id, title: info.title ?? '', reason, detail: /^[\w:.%-]{1,200}$/.test(detail ?? ' ') ? detail : null, other, from: info.by?.name ?? null, ...(names ? { names } : {}),
      project: ['project_unmapped', 'folder_missing'].includes(reason) ? { id: info.project, title: run.cloudProjects.get(info.project)?.title ?? null } : null,
    })
  }

  // ---- save ----

  const projectOfNew = (run, projectId) => cloudProject(run, { projectId, projectFolder: run.projects.find(project => project.projectId === projectId)?.folder ?? null }, null)
  const isWholeIn = (run, entry) => entry.parts.every(({ blobs }) => blobs.every(name => run.have.has(blobPath(name))))

  async function saveAll(run) {
    run.have = new Map()
    const here = state.threads().filter(st => isKnown(st) && isHere(run, st.id))
    const explicit = run.options.threads ? new Set(run.options.threads) : null
    const wanted = here.filter(st => explicit ? explicit.has(st.id) : isSelected(st.info))
    const ids = [], shells = new Set(), seen = new Set()
    const add = id => {
      if (seen.has(id)) return
      seen.add(id)
      const st = state.thread(id)
      if (!isKnown(st) || !isHere(run, id)) return void (run.listed.get(id)?.deleted && shells.add(id))
      for (const need of st.header.needs ?? []) add(need)
      ids.push(id)
      for (const later of st.header.awaits ?? []) add(later)
    }
    for (const { id } of wanted) add(id)
    // Not known at all: it was at work every time we looked.
    for (const [id, why] of run.refused) {
      const st = state.thread(id)
      const { title, projectId } = run.listed.get(id)
      if (isKnown(st) ? seen.has(id) : explicit ? explicit.has(id) : isSelected({ project: projectOfNew(run, projectId) })) skip(run, id, { ...st?.info, title }, why)
    }

    const open = () => ids.filter(id => !run.refused.has(id) && !state.thread(id).sent)
    if (ids.length > 0) {
      run.have = new Map((await run.remote.list('blobs')).map(({ path: place, size }) => [place, size]))
      // Contents that are gone from the cloud go up again, as long as this PC still has just that version. Every time,
      // not only when something is new here: the others wait for them, and nobody else may have them.
      for (const id of ids) {
        const st = state.thread(id)
        if (st.sent && st.local === st.fingerprint && !isWholeIn(run, st.entry)) state.putThread(id, { sent: 0 })
      }
    }
    const todo = open()
    let written = now()
    for (const [index, id] of todo.entries()) {
      await run.pace()
      const st = state.thread(id)
      run.progress('save', index, todo.length, st.info.title)
      if (st.lost) {
        skip(run, id, st.info, { reason: 'set_back', detail: null })
        continue
      }
      try {
        await saveThread(run, id)
      } catch (error) {
        if (run.over()) throw error
        const why = skipReason(error)
        if (!why) throw error
        skip(run, id, st.info, why)
      }
      run.at('saved')
      if (now() - written > MANIFEST_EVERY_MS) {
        await writeManifest(run)
        written = now()
      }
    }
    for (const id of shells) await saveShell(run, id)
    run.progress('save', todo.length, todo.length)
    await writeManifest(run)
  }

  const entryOf = (out, st, parts) => ({ id: out.header.threadId, clock: st.clock, fingerprint: out.header.fingerprint, schema: out.header.schema, needs: out.header.needs, parts, info: st.info })

  async function saveThread(run, id) {
    const before = state.thread(id)
    for (let attempt = 1; ; attempt++) {
      const out = await takeOut(run, id)
      try {
        let st = note(run, out)
        if (st.fingerprint !== out.header.fingerprint) st = advance(run, st)
        if (state.thread(id).header.owed?.some(({ unseen }) => unseen)) await loadOwed(run, id, state.thread(id).header.owed)
        const found = await collect(run, out)
        const held = heldChanges(run, id, found)
        if (held.length > 0) throw new NotNow('in_use', null, null, held.map(name => path.posix.basename(name)))
        const { collected, owed } = await withOwed(run, id, found)
        const { parts, notes } = await upload(run, out, collected, notesOf(state.thread(id).header))
        run.at('uploaded')
        // Rows and files were read one after the other. When something happened in between they do not belong together.
        if (await bridge.revision(id) !== out.header.revision) fail('changed', 'the thread went on while it was saved')
        // What stays here on purpose is said once, and again when it is something else.
        const onPurpose = collected.left.filter(({ what }) => what === 'picked' || what === 'parts'), stays = onPurpose.length ? JSON.stringify(onPurpose) : null
        const { header } = state.thread(id)
        const left = stays === header.stays ? collected.left.filter(part => !onPurpose.includes(part)) : collected.left
        state.atomically(() => {
          state.putThread(id, { entry: entryOf(out, st, parts), sent: 1, header: { ...header, stays, ...withNotes(header, notes) } })
          run.report.add('saved', {
            thread: id, title: st.info.title ?? '', isNew: before.entry === null, bytes: sizeOf({ parts }), left, worktree: out.header.worktrees.length > 0,
          })
          if (owed.length > 0) reportFiles(run, id, { blocked: owed.map(({ name }) => name) })
        })
        return
      } catch (error) {
        if (run.over() || error?.code !== 'changed' || attempt === ATTEMPTS) throw error
      } finally {
        if (!run.over()) await fs.promises.rm(out.folder, { recursive: true, force: true })
      }
    }
  }

  /** The empty rest of a deleted thread, for a fork that shows its turns. */
  async function saveShell(run, id) {
    if (state.thread(id)?.deleted === 'shell' && state.thread(id).entry) return
    try {
      const out = await takeOut(run, id, { known: null, includeDeleted: true })
      if (state.begun(`shell:${id}`)?.fingerprint === out.header.fingerprint) return
      if (run.have.size === 0) run.have = new Map((await run.remote.list('blobs')).map(({ path: place, size }) => [place, size]))
      const { parts } = await upload(run, out, { files: [] })
      const { projectId: _, ...info } = out.header.info
      state.begin(`shell:${id}`, entryOf(out, { clock: copyClock(out.header.fingerprint), info: { ...info, project: out.project, accounts: out.accounts, by: { id: run.device.id, name: run.device.name }, deleted: true } }, parts))
    } catch (error) {
      // Its fork says at the other PC that something is missing.
      if (run.over() || !skipReason(error)) throw error
    }
  }

  /** Everything this PC has in the cloud, as one list. Written only when something in it is new. */
  async function writeManifest(run) {
    const packages = new Map()
    const threads = state.threads().filter(st => isKnown(st) && st.entry && (!st.deleted || st.deleted === 'shell'))
    for (const st of threads) if (!st.deleted) packages.set(st.id, st.sent && !st.lost ? { ...st.entry, clock: st.clock, info: st.info } : st.entry)
    const needs = [...packages.values()].flatMap(({ needs }) => needs)
    for (const id of needs) {
      if (packages.has(id)) continue
      const pack = threads.find(st => st.id === id)?.entry ?? state.begun(`shell:${id}`)
      if (pack) packages.set(id, pack)
    }
    const used = new Set([...packages.values()].map(({ info }) => info.project).filter(Boolean))
    const projects = await Promise.all([...used].map(async id => {
      const here = state.project(id)?.project ?? id
      const own = run.projects.find(({ projectId }) => projectId === here)
      return own ? describeProject({ id, title: own.title, root: own.folder }) : run.cloudProjects.get(id) ?? { id, title: '' }
    }))
    for (const project of projects) run.cloudProjects.set(project.id, project)
    state.set('projects', Object.fromEntries(run.cloudProjects))
    const content = hashOf(JSON.stringify([run.device, [...packages.values()], projects]))
    const last = state.get('manifest', { number: 0 })
    if ((last.content === content || packages.size === 0 && last.number === 0) && !run.again) return
    const number = nextNumber(run.numbers, last.number)
    const { path: place, file } = await sealManifest({ device: { id: run.device.id, name: run.device.name }, number, writtenAt: Math.max(0, Math.trunc(now())), packages: [...packages.values()], projects }, run.keys)
    run.at('manifest:sealed')
    state.set('manifest', { number, hash: hashOf(file), content })
    run.at('manifest:noted')
    await run.remote.write(place, file)
    run.at('manifest:written')
    run.again = false
    run.numbers = [...run.numbers, number]
    for (const old of outdatedManifests(run.numbers)) await run.remote.remove(manifestPath(run.device.id, old))
    run.numbers = run.numbers.filter(kept => !outdatedManifests(run.numbers).includes(kept))
  }

  // ---- what others call ----

  const save = (options = {}) => perform('save', options, async run => {
    await removeOld(run)
    const numbers = await readCloud(run, { others: false })
    await look(run)
    // Threads from another cloud: somebody may have been here first with files this PC does not have.
    const unmet = state.threads().filter(st => st.header.unmet && st.entry === null && isHere(run, st.id))
    if (unmet.length > 0) await readOthers(run, numbers)
    for (const { id } of unmet) await noteUnmet(run, id, run.cloud.get(id) ?? [])
    await saveAll(run)
  })
  const fetch = (options = {}) => perform('fetch', options, fetchAll)
  const sync = (options = {}) => perform('sync', options, async run => {
    await removeOld(run)
    await fetchAll(run)
    await saveAll(run)
  })

  async function preview(kind) {
    const threads = []
    const report = await perform(kind === 'save' ? 'preview_save' : 'preview_fetch', {}, async run => {
      if (kind === 'fetch') await readCloud(run)
      await look(run)
      if (kind === 'fetch') addOwn(run)
      const projectOf = info => info.project ? { id: info.project, title: run.cloudProjects.get(info.project)?.title ?? run.projects.find(({ projectId }) => projectId === info.project)?.title ?? '' } : null
      if (kind === 'save') {
        for (const [id, listed] of run.listed) {
          if (listed.deleted) continue
          await run.pace()
          const st = state.thread(id), refused = run.refused.get(id)
          const row = { id, title: listed.title, project: isKnown(st) ? projectOf(st.info) : null, selected: !isKnown(st) || isSelected(st.info), bytes: st?.entry ? sizeOf(st.entry) : null, left: [] }
          if (refused || st.lost || st.sent) {
            threads.push({ ...row, state: refused ? refused.reason : st.lost ? 'set_back' : 'saved' })
            continue
          }
          const out = await takeOut(run, id)
          const { files, left } = await collect(run, out)
          await fs.promises.rm(out.folder, { recursive: true, force: true })
          threads.push({ ...row, state: st.entry ? 'changed' : 'new', left, bytes: [...out.rows, ...files].reduce((sum, { size }) => sum + size, 0) })
        }
        return
      }
      for (const id of run.cloud.keys()) {
        const plan = decide(run, id, {})
        const version = plan.winner && !plan.winner.own ? plan.winner : plan.cloud.find(({ info }) => !info.deleted)
        if (plan.kind === 'nothing' || !version) continue
        const { info } = plan.kind === 'conflict' ? plan.losers.find(({ own }) => !own) ?? version : version
        const refused = run.refused.get(id)
        const waits = refused ? refused.reason : isHere(run, id) && plan.kind !== 'keep' && await bridge.isViewed(id) ? 'viewed' : null
        threads.push({
          id, title: info.title ?? '', project: projectOf(info), from: info.by?.name ?? null, updatedAt: info.updatedAt ?? null, selected: isSelected(info),
          bytes: sizeOf(version.entry), state: plan.kind === 'keep' ? 'same' : plan.kind, waits: plan.kind === 'keep' ? null : waits, needs: version.entry.needs,
        })
      }
    }, { connected: kind === 'fetch', marked: false })
    return { threads, bytes: threads.filter(({ selected, state }) => selected && !['same', 'saved', 'deleted_here'].includes(state)).reduce((sum, { bytes }) => sum + (bytes ?? 0), 0), report }
  }

  return {
    /** Whether the access can be stored on this PC: "ready", "locked", "no_keyring" or "unsupported_platform". */
    async storage() {
      await secrets.tidy?.()
      return await secrets.state?.() ?? 'ready'
    },
    /** For the page. Nothing in it is a secret, and nothing of it asks the cloud. */
    status: () => ({
      connected: stored !== null || secrets.exists(),
      // This PC was disconnected, and its keyring may still have the access: storage() deletes it once it can.
      leftover: secrets.leftover?.() ?? false,
      device: state.get('device'), cloud: state.get('cloud'), selection: state.get('selection', { all: true }),
      running: active && { kind: active.kind, paused: active.paused !== null, ...active.progress },
      unfinished: active ? null : state.begun('run'), backup: state.get('backup'), report: state.get('report'),
      // Folders beside the cloud's that carry its name; whether a new password was cut off on its way.
      twins: state.get('twins', []), passwordOpen: active?.kind !== 'password' && state.begun('password') !== null,
    }),

    /**
     * Whether another PC has set up this cloud already, before anybody is asked for a password: a new one, or the one
     * of the other PC. Changes nothing.
     * @returns {Promise<{ vault: boolean, known: boolean, changed: boolean, twins: string[] }>}  known: this PC has its
     *   key already; changed: its password is not the first one; twins: other folders beside it with its name
     */
    look: ({ access }) => alone('look', async signal => {
      const remote = openRemote(access, signal)
      try {
        // Alone and first: a password that is refused must go out only once.
        if (await remote.read(VAULT_FILE) === null) {
          if ((await remote.list('devices')).length > 0) fail('vault_missing', 'vault.json has not arrived yet')
          return { vault: false, known: false, changed: false, twins: await remote.twins?.() ?? [] }
        }
        const { file, revision } = await twice(async () => {
          const file = await remote.read(VAULT_FILE) ?? fail('vault_missing', 'vault.json is not there')
          return { file, revision: readVault(file).revision }
        }, { signal, ...patience })
        return { vault: true, known: await isMine(file), changed: revision > 1, twins: await remote.twins?.() ?? [] }
      } finally {
        remote.close()
      }
    }),

    /**
     * Sets up the cloud on this PC, or makes a new vault where there is none.
     * @param {object} how
     * @param {{ kind: 'folder', folder: string }|{ kind: 'webdav', address: string, name: string, password: string, localHttp?: boolean, login?: string }} how.access
     *   login: the address of the Nextcloud whose login gave this password, which disconnect() takes back there
     * @param {string} how.password    of the vault, at least 12 characters
     * @param {string} how.deviceName  how this PC is called on the others
     * @param {boolean} [how.replaceVault]  put a new vault in the place of one that stays cut off, after asking the
     *   user: what is in the cloud cannot be read any more
     * @param {boolean} [how.unseen]  replaceVault, although this PC could read what is there and has not seen all of it
     * @returns {Promise<{ created: boolean }>}
     */
    connect: ({ access, password, deviceName, replaceVault = false, unseen = false }) => alone('connect', async signal => {
      // Where the access cannot be kept nothing begins: not a new vault in the cloud either.
      await secrets.ready?.()
      const remote = openRemote(access, signal)
      const wait = { signal, ...patience }
      try {
        let file = await remote.read(VAULT_FILE)
        let vault, created = false
        if (file && !replaceVault) {
          let first = true
          vault = await twice(async () => {
            if (!first) file = await remote.read(VAULT_FILE) ?? fail('vault_missing', 'vault.json is not there')
            first = false
            return openVault(file, password)
          }, wait)
        } else {
          // Files of other PCs and no vault.json: the folder is still catching up. A new one would lock them all out.
          if (!replaceVault && (await remote.list('devices')).length > 0) fail('vault_missing', 'vault.json has not arrived yet')
          const made = await createVault(password)
          // Everything there now is sealed with the old key. Written down before the new vault takes its place, and only
          // for this one: whatever happens in between, no file of a vault that still counts is taken away. Nor one whose
          // vault.json is not here, or not whole: it may still be on its way, and then that one stays the vault.
          if (replaceVault && isWholeVault(file)) {
            const [devices, blobs] = await Promise.all(['devices', 'blobs'].map(place => remote.list(place)))
            // The user was told what only the cloud has (preview). That must still be all of it.
            const looked = { ...state.get('looked', {}), [device().id]: state.get('manifest', { number: 0 }).number }
            const isNews = ({ path: place }) => {
              const found = parseManifestPath(place)
              return found !== null && found.number > (looked[found.device] ?? 0)
            }
            if (!unseen && await isMine(file) && devices.some(isNews)) fail('more_came', 'another PC has saved since')
            state.set('old', { vault: made.id, files: [...devices, ...blobs].map(({ path: place }) => place) })
          }
          at('connect:listed')
          const placed = await placeVault(remote, made.file, { replace: replaceVault, ...wait })
          created = placed.ours
          file = placed.file
          vault = created ? made : await openVault(placed.file, password)
        }
        const next = { access, vault: { id: vault.id, dataKey: vault.dataKey.toString('base64'), revision: vault.revision }, name: String(deviceName ?? '').trim().slice(0, 60) || 'PC' }
        // What was agreed with another cloud means nothing in this one. The folders of the projects still do, and what each
        // thread was before. Before the access, so that these notes never meet the new cloud, wherever the power goes.
        if (state.get('vault') !== vault.id) state.atomically(() => {
          const selection = state.get('selection', { all: true }), backup = state.get('backup'), old = state.get('old')
          forgetCloud(state)
          state.set('selection', selection)
          state.set('backup', backup)
          if (old?.vault === vault.id) state.set('old', old)
        })
        at('connect:forgotten')
        const former = (stored ?? await secrets.load().catch(() => null))?.access
        await secrets.save(next)
        at('connect:stored')
        state.atomically(() => {
          state.set('vault', vault.id)
          state.set('vaultFile', hashOf(file))
          state.finish('password')
          state.set('device', { ...device(), name: next.name })
          state.set('cloud', { kind: kindOf(access) })
          // What went wrong with the access before says nothing about this one. A run that is still open goes on.
          if (state.get('report')?.end === 'failed') state.set('report', null)
        })
        stored = next
        await noteTwins(remote)
        if (former?.password !== access.password) await forgetLogin(former)
        return { created }
      } finally {
        remote.close()
      }
    }),
    /**
     * Another password for the cloud this PC is connected with. The old one is not needed, the key is here. Only
     * vault.json is written anew: every PC that is connected stays so, and the next one to be connected needs the new one.
     * `access`: another way into the same cloud, for a PC whose own does not lead there any more.
     */
    changePassword: ({ password, access }) => alone('password', async signal => {
      const now = await loadAccess()
      const remote = openRemote(access ?? now.access, signal)
      const wait = { signal, ...patience }
      try {
        const key = keyOf(now.vault)
        const { file } = await readOwnVault(remote, key, wait)
        const next = await changePassword(file, key, password)
        // Whatever cuts it off, and be it in the middle of the file: what belongs there is known, and the next run brings
        // it to an end and says which password counts (openCloud).
        state.begin('password', { file: next.file.toString('base64'), before: hashOf(file) })
        at('password:noted')
        try {
          if (!(await placeVault(remote, next.file, { replace: true, ...wait })).ours) fail('password_unsure', 'another PC has written vault.json at the same moment')
        } catch (error) {
          if (REFUSED.has(error?.code) && (await remote.read(VAULT_FILE).catch(() => null))?.equals(file)) {
            state.finish('password')
            throw error
          }
          fail('password_unsure', 'nobody knows whether vault.json was written')
        }
        at('password:placed')
        const changed = { ...now, vault: { ...now.vault, revision: next.revision } }
        await secrets.save(changed)
        stored = changed
        state.atomically(() => {
          state.set('vaultFile', hashOf(next.file))
          state.finish('password')
        })
      } finally {
        remote.close()
      }
    }),
    /**
     * Forgets key and access. What this PC and the cloud agreed on stays, for the case that they come together again.
     * @returns {Promise<{ passwordRemoved: boolean|null, accessRemoved: boolean }>}  passwordRemoved: whether the Nextcloud
     *   has forgotten this PC too; null: there was no login there. accessRemoved: false while a keyring that does not
     *   answer may still have the access
     */
    async disconnect() {
      await this.cancel()
      return alone('disconnect', async () => {
        // One that cannot be opened any more cannot be taken back either.
        const access = (stored ?? await secrets.load().catch(() => null))?.access, had = secrets.exists() && state.get('cloud')?.kind === 'nextcloud'
        const accessRemoved = await secrets.remove() !== false
        stored = null
        state.finish('run')
        state.finishAll('done:')
        return { passwordRemoved: access || !had ? await forgetLogin(access) : false, accessRemoved }
      })
    },

    /** Which threads: { all: true } or { projects: [id of the project in the cloud, null for those without one] } */
    setSelection(selection) {
      const projects = selection?.all === true ? null : selection?.projects
      if (projects !== null && !(Array.isArray(projects) && projects.every(id => id === null || typeof id === 'string'))) fail('invalid', 'not a choice of projects')
      state.set('selection', projects === null ? { all: true } : { projects: [...new Set(projects)] })
    },
    /** Every project of this PC and the cloud, with where its threads go on here. `here`: that is a project of this PC. */
    async projects() {
      const { projectsRoot, scratchRoot } = await host()
      const own = (await bridge.listProjects()).filter(({ folder }) => !samePath(folder, scratchRoot)).map(({ projectId, title, folder }) => ({ id: projectId, title, root: folder }))
      const mapped = new Map(state.projects().map(project => [project.id, project]))
      const cloud = Object.values(state.get('projects', {}))
      const others = own.filter(({ id }) => !cloud.some(project => project.id === id) && ![...mapped.values()].some(({ project }) => project === id))
      return Promise.all([...cloud, ...others.map(({ id, title }) => ({ id, title }))].map(async project => {
        const at = mapped.get(project.id)
        const suggestions = await suggestFolders({ project, mapped: at?.folder ? { folder: at.folder, projectId: at.project } : null, projects: own, projectsRoot })
        return { id: project.id, title: project.title, here: at?.folder !== null && own.some(({ id }) => id === (at?.project ?? project.id)), chosen: at ? { folder: at.folder } : null, suggestions }
      }))
    },
    /** Where the threads of a project of the cloud go on here. `folder` null: each in a folder of its own, without a project. */
    setProject(id, { folder, projectId = null }) {
      if (folder !== null && !(typeof folder === 'string' && path.isAbsolute(folder))) fail('invalid', 'a project needs its full folder')
      state.putProject(id, { folder, project: folder === null ? null : projectId })
    },

    /** 'save': every thread here with its size; 'fetch': every one in the cloud and what it would mean. */
    preview,
    save, fetch, sync,
    pause() {
      if (active && !active.paused) {
        active.paused = Promise.withResolvers()
        const { paused } = active
        active.controller.signal.addEventListener('abort', () => paused.resolve(), { once: true })
        // A preview has no notes: those there are belong to a run that waits.
        if (active.marked) mark({ paused: true })
      }
    },
    resume() {
      if (!active?.paused) return
      active.paused.resolve()
      active.paused = null
      if (active.marked) mark({ paused: undefined })
    },
    /** Ends the run. What is done stays, and nothing is half done. */
    async cancel() {
      const mine = active
      mine?.controller.abort(new DOMException('stopped', 'AbortError'))
      await mine?.over.catch(() => {})
    },
    /**
     * A run that a restart or a lost connection cut off: { kind, threads, withoutBackup?, paused?, failed?, tries? }, for
     * save(), fetch() or sync(). paused: the user had stopped it for a while; failed: the code it ended with; tries: as
     * it was given to that run (options.tries), and gone when that one came to an end or Void Code ended as it should.
     */
    unfinished: () => active ? null : state.begun('run'),
    /** The user does not want it to go on. */
    forgetUnfinished() {
      const open = active ? null : state.begun('run')
      if (!open) return
      const before = state.allBegun().filter(({ name }) => name.startsWith('done:')).map(({ value }) => value)
      state.finish('run')
      state.finishAll('done:')
      // Otherwise the page would go back to what the run before it said.
      state.set('report', { ...createReport(open.kind, now(), { before }), endedAt: now(), end: 'cancelled' })
    },
    /** For the end of Void Code or of the switch. A run stops where it is and stays open for unfinished(). */
    async close() {
      if (closing) return
      closing = true
      if (active?.marked) mark({ tries: undefined })
      await this.cancel()
      state.close()
    },
  }
}

function isWholeVault(file) {
  try {
    return file !== null && Boolean(readVault(file))
  } catch {
    return false
  }
}
const hashOf = value => crypto.createHash('sha256').update(value).digest('hex')
