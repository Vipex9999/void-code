// Cloud Sync: a thread between the database of the server and the cloud. Taken out it lies in files of a folder of its
// own (the server's snapshot must not wait for a cloud, nor a write for a download), and from there it goes on.
//
// A package in the cloud has these parts (manifest.mjs):
//   header      one JSON: { header } as the server gave it. The import checks every row against it
//   rows        the rows, one part for each section, in their order
//   attachment  name: the file in Void Code's folder of attachments
//   session     name: a session file of Claude, below its folder for the thread's folder
//   file        name: a file of a thread without a project, below its folder
//
// `run` below is what one run works with: { bridge, state, host, keys, remote, have, staging, signal, tick }.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { joinPieces, pieces, prepareBlob } from './blobs.mjs'
import { fail } from './crypto.mjs'
import { cut, outgoing } from './lines.mjs'
import { collectSessions, projectFolder, stageSessions } from './native-claude.mjs'
import { createFolderMap, isSafeName, samePath } from './paths.mjs'
import { isWhole, twice } from './remote.mjs'
import { collectFolder, LIMITS, missedOf, readEntry, stageFiles } from './scratch.mjs'

const THREADS = 'orchestration_v2_projection_threads'
const RUNS = 'orchestration_v2_projection_runs'
export const CLAUDE = 'claudeAgent'
const UPLOADS = 4
const TOKEN_FOLDER = '<void-cloud-sync>/folder'

/** Why the server did not do something, or null for every other error. */
export const refusalOf = error => error?._tag === 'VoidSyncBridgeRefused' || error?.name === 'VoidSyncBridgeRefused' ? { reason: error.reason, detail: error.detail } : null

/** Again for a moment, while the server still finishes what a turn or a deletion left to do. */
export async function atRest(run, work) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work()
    } catch (error) {
      const refused = refusalOf(error)
      if (refused?.reason !== 'busy' || refused.detail !== 'effect' || attempt === 20) throw error
      await delay(100, undefined, { signal: run.signal })
    }
  }
}

// ---- accounts ----

const sharedSession = account => `provider-session:provider-instance:${encodeURIComponent(account)}:shared`
/** Another account in a row. Only where the row says which one it belongs to, never in what somebody wrote or a tool said. */
function renameAccounts(row, names) {
  if (names.size === 0) return row
  const next = { ...row }
  const sessions = new Map([...names].map(([from, to]) => [sharedSession(from), sharedSession(to)]))
  for (const column of ['provider_instance_id', 'provider_session_id']) {
    const value = (column === 'provider_instance_id' ? names : sessions).get(row[column])
    if (value !== undefined) next[column] = value
  }
  if (typeof row.payload_json === 'string' && [...names.keys()].some(from => row.payload_json.includes(from))) {
    const payload = JSON.parse(row.payload_json)
    if (names.has(payload.providerInstanceId)) payload.providerInstanceId = names.get(payload.providerInstanceId)
    if (sessions.has(payload.providerSessionId)) payload.providerSessionId = sessions.get(payload.providerSessionId)
    if (names.has(payload.modelSelection?.instanceId)) payload.modelSelection.instanceId = names.get(payload.modelSelection.instanceId)
    next.payload_json = JSON.stringify(payload)
  }
  return next
}

/**
 * Which account here stands for each one of a package: itself, what was used for it before, else one of the same agent.
 * @returns {{ names: Map<string, string>, missing: string[] }}  missing: agents this PC has not set up
 */
export function matchAccounts(accounts = [], here, before = {}) {
  const names = new Map(), missing = []
  for (const { id, driver } of accounts) {
    if (here.some(own => own.id === id && own.driver === driver)) continue
    const same = here.filter(account => account.driver === driver), ready = same.filter(({ enabled }) => enabled !== false)
    const own = same.find(account => account.id === before[id]) ?? ready.find(account => account.id === driver) ?? ready[0] ?? same[0]
    if (own) names.set(id, own.id)
    else missing.push(driver)
  }
  return { names, missing: [...new Set(missing)] }
}
/** The way back, so that the first PC finds its own account in the package again. */
const originalAccounts = (named = {}) => new Map(Object.entries(named).reverse().map(([from, to]) => [to, from]))

// ---- folders ----

/** Placeholders for the folders of one thread, in both directions. `account`: the one it goes on with here. */
export function foldersOf(run, { folder, former = [] }, account) {
  const claude = run.host.accounts.filter(({ driver, configDir }) => driver === CLAUDE && configDir)
  const first = claude.find(({ id }) => id === account) ?? claude[0]
  const configs = [first, ...claude.filter(other => other !== first)].filter(Boolean).map(({ configDir }) => configDir)
  const others = former.filter(other => !samePath(other, folder))
  return {
    configDir: configs[0] ?? null,
    map: createFolderMap({ folder, former: others, claude: [folder, ...others].flatMap(from => configs.map(config => projectFolder(config, from))), attachments: run.host.attachments }),
  }
}

const isScratch = (run, folder) => folder !== null && samePath(folder, run.host.scratchRoot)

const real = folder => fs.promises.realpath(folder).catch(() => folder)
/**
 * Whether the files of a thread are ours to take along and to write: only in a folder that Void Code made for it, which
 * lies right below the place for threads without a project, today's or a former one. In the chat the user can choose any
 * other folder for such a thread, such as all documents. That one stays on its PC, as a project does.
 */
export async function hasOwnFiles(run, place) {
  if (!place.own) return false
  const parent = path.dirname(place.folder), known = await real(parent)
  for (const root of run.host.scratchRoots ?? [run.host.scratchRoot]) if (samePath(parent, root) || samePath(known, await real(root))) return true
  return false
}

/** The project of the cloud a thread belongs to, null for none. A thread keeps its own when it goes into another one here. */
export function cloudProject(run, place, known) {
  if (known && known.header.place.project === place.projectId) return known.info.project
  if (isScratch(run, place.projectFolder)) return null
  return run.state.projects().find(({ project }) => project === place.projectId)?.id ?? place.projectId
}

// ---- out of the server ----

/** What has to be known of the rows besides what the header says. */
function scan(text, found) {
  for (const line of text.split('\n')) {
    if (line.startsWith(`["${RUNS}",`)) {
      const [, row] = JSON.parse(line)
      found.runs.push([row.run_id, JSON.parse(row.payload_json).userMessageId ?? null, row.thread_id, row.status])
    } else if (line.startsWith(`["${THREADS}",`)) {
      const [, row] = JSON.parse(line)
      if (row.deleted_at === null) found.live.push(row.thread_id)
    }
  }
}

/** What the export asks for, also the one an import makes of the thread here to see that it is still what it was. */
export function placing(run, known, taken = {}) {
  return place => {
    const project = cloudProject(run, place, known)
    const former = [place.projectFolder, ...place.folders].filter(other => other !== null && !isScratch(run, other))
    taken.place = { project: place.projectId, folder: place.threadFolder ?? place.projectFolder ?? place.folders[0] ?? run.host.scratchRoot, former, own: place.threadFolder !== null }
    taken.project = project
    const { map } = foldersOf(run, taken.place)
    const names = originalAccounts(known?.header.accounts)
    return {
      keepsFolder: project === null,
      toPackage: (table, row) => {
        const next = renameAccounts(map.toPackage(table, row), names)
        if (next.provider_instance_id && next.provider) taken.accounts?.set(next.provider_instance_id, next.provider)
        return next
      },
    }
  }
}

/** The texts of the rows, one after the other: together they can be larger than what this process may hold. */
const textsOf = files => ({ * [Symbol.iterator]() { for (const file of files) yield fs.readFileSync(file, 'utf8') } })

/**
 * A thread as it is here now, with its rows in files.
 * @returns {Promise<object>}  { header, place, project, runs, live, accounts, rows: [{ name, file, size }], texts }
 *   runs: [run, the message it began with, thread, status]; live: the threads of it that are not deleted
 */
export async function takeOut(run, id, { known = run.state.thread(id), includeDeleted = false } = {}) {
  const { bridge, staging, signal } = run
  const out = await atRest(run, async () => {
    const folder = path.join(staging, `out-${++run.count}`)
    await fs.promises.mkdir(folder, { recursive: true, mode: 0o700 })
    const taken = { folder, rows: [], runs: [], live: [], accounts: new Map() }
    taken.header = await bridge.exportThread({
      threadId: id, includeDeleted, ...(signal ? { signal } : {}),
      place: placing(run, known, taken),
      onSection: async ({ name, text }) => {
        const file = path.join(folder, `${taken.rows.length}.ndjson`)
        await fs.promises.writeFile(file, text, { mode: 0o600 })
        taken.rows.push({ name, file, size: Buffer.byteLength(text) })
        scan(text, taken)
      },
    })
    taken.accounts = [...taken.accounts].map(([account, driver]) => ({ id: account, driver }))
    return taken
  })
  return { ...out, id, texts: textsOf(out.rows.map(({ file }) => file)) }
}

const files = async folder => (await fs.promises.readdir(folder, { withFileTypes: true }).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error))).filter(entry => entry.isFile()).map(({ name }) => name)
/** Files of attachments are named by the id and an ending. */
const attachmentFiles = async (run, ids) => {
  if (ids.length === 0) return []
  run.attachments ??= Map.groupBy(await files(run.host.attachments), name => name.slice(0, name.lastIndexOf('.')))
  return ids.flatMap(id => run.attachments.get(id) ?? []).filter(isSafeName)
}

/**
 * The files that go with a thread that was taken out.
 * @returns {Promise<{ files: object[], left: { what: 'attachment'|'sessions'|'folder'|'picked'|'parts', name?: string, names?: string[] }[], folder: { skipped: object[] }|null }>}
 *   left: stays here. The first three are too large; picked: the folder is none of ours; parts: these names in it stay
 *   folder: the files of its own folder are among them, and what of it was left out
 */
export async function collect(run, { header, place, project }) {
  const found = [], left = []
  let own = null
  for (const name of new Set(await attachmentFiles(run, header.attachments))) {
    const file = path.join(run.host.attachments, name)
    const { size, mtimeMs } = await fs.promises.lstat(file)
    if (size > LIMITS.attachment) left.push({ what: 'attachment', name })
    else found.push({ role: 'attachment', name, file, size, mtimeMs })
  }
  const ids = header.sessions.filter(({ driver }) => driver === CLAUDE).map(({ nativeId }) => nativeId)
  for (const { driver, configDir } of run.host.accounts) {
    if (driver !== CLAUDE || !configDir || ids.length === 0) continue
    const sessions = await collectSessions({ configDir, ids })
    if (sessions.over) left.push({ what: 'sessions' })
    // The same session under two accounts was copied by hand. One is enough, the first.
    for (const file of sessions.files) if (!found.some(other => other.role === 'session' && other.name === file.name)) found.push({ role: 'session', ...file })
  }
  if (project === null && place.own && !await hasOwnFiles(run, place)) left.push({ what: 'picked' })
  else if (project === null && place.own) {
    const folder = await collectFolder(place.folder).catch(error => error.code === 'ENOENT' ? { files: [], skipped: [] } : Promise.reject(error))
    // One that another program only keeps for now does not stay here for good (heldChanges of owed.mjs).
    const names = missedOf(folder.skipped.filter(({ held }) => !held))
    if (folder.over) left.push({ what: 'folder' })
    else {
      own = { skipped: folder.skipped }
      if (names.length > 0) left.push({ what: 'parts', names })
      found.push(...folder.files.map(file => ({ role: 'file', ...file })))
    }
  }
  return { files: found, left, folder: own }
}

// ---- into the cloud ----

/** Whether a content is in the cloud, and whole. */
export async function isUp(run, place) {
  const there = run.have.get(place)
  if (there === undefined || !(run.sure.has(place) || await isWhole(run.remote, { path: place, size: there }))) return false
  run.sure.add(place)
  return true
}

/** Uploads what the cloud does not have, some at a time. A piece counts only once it is there. */
function uploads(run) {
  const waiting = new Set()
  let failed
  const put = async blob => {
    if (await isUp(run, blob.path)) return
    const file = await blob.file()
    await run.remote.write(blob.path, file)
    run.have.set(blob.path, file.length)
    run.sure.add(blob.path)
    run.tick(file.length)
  }
  return {
    async add(plain) {
      const blob = prepareBlob(plain, run.keys)
      while (waiting.size >= UPLOADS && !failed) await Promise.race(waiting)
      if (failed) throw failed.error
      const job = put(blob).catch(error => { failed ??= { error } }).finally(() => waiting.delete(job))
      waiting.add(job)
      return blob.name
    },
    async end() {
      await Promise.all(waiting)
      if (failed) throw failed.error
    },
  }
}

/**
 * Puts a package into the cloud, all but its place in a manifest.
 * @param {(name: string) => object|null} [noteOf]  what is noted of a file in the thread's own folder (lines.mjs)
 * @returns {Promise<{ parts: object[], notes: Record<string, object> }>}  notes: of those files as they are in the cloud now
 */
export async function upload(run, out, collected, noteOf = () => null) {
  const queue = uploads(run), count = collected.files.length
  const parts = [], notes = {}
  const add = async (part, source) => {
    const blobs = []
    let size = 0
    for await (const piece of pieces(source)) {
      await run.pace()
      size += piece.length
      blobs.push(await queue.add(piece))
    }
    parts.push({ ...part, size, blobs })
    return parts.at(-1)
  }
  try {
    await add({ role: 'header' }, [Buffer.from(JSON.stringify({ header: out.header }), 'utf8')])
    for (const { name, file } of out.rows) await add({ role: 'rows', name }, fs.createReadStream(file))
    for (const entry of collected.files) {
      // It is in the cloud already and not here (owed.mjs).
      if (entry.blobs) {
        parts.push(entry)
        continue
      }
      const hash = crypto.createHash('sha256')
      const part = await add({ role: entry.role, name: entry.name }, (async function* () {
        for await (const chunk of readEntry(entry)) {
          if (entry.role === 'file') hash.update(chunk)
          yield chunk
        }
      })())
      if (entry.role !== 'file') continue
      const found = hash.digest('hex'), from = outgoing(found, noteOf(entry.name))
      Object.assign(part, from, { line: cut(from.line, count) })
      notes[entry.name] = { hash: found, ...from, line: part.line, stat: [entry.size, entry.mtimeMs] }
    }
  } finally {
    await queue.end()
  }
  return { parts, notes }
}

// ---- out of the cloud ----

const loader = run => async place => {
  await run.pace()
  const file = await run.remote.read(place)
  if (file) run.tick(file.length)
  return file
}
/** One part, read a second time before it is called changed: a cloud folder may just be writing it. */
async function whole(run, part) {
  return twice(async () => {
    const all = []
    for await (const piece of joinPieces(part, loader(run), run.keys)) all.push(piece)
    return Buffer.concat(all)
  }, run.patience)
}

const isHere = async (run, { name, size }) => isSafeName(name) && (await fs.promises.lstat(path.join(run.host.attachments, name)).catch(() => null))?.size === size

/**
 * The files of a thread that is here, as if they had come from the cloud: its copy gets its own.
 * @param {(collected: object) => object} [change]  what else goes with them, or does not
 */
export async function stageHere(run, out, change = collected => collected) {
  const { files: found } = change(await collect(run, out))
  const staged = { attachment: [], session: [], file: [] }
  for (const role of ['attachment', 'file']) {
    const list = found.filter(file => file.role === role)
    staged[role] = await stageFiles(path.join(out.folder, role), list, readEntry)
  }
  return staged
}

/**
 * A package from the cloud in files of this PC, checked but not in its place yet.
 * @returns {Promise<object>}  as takeOut(), with `staged`: { attachment, session, file }, each as stageFiles() gives them
 */
export async function takeIn(run, entry, { copy = false, roles = ['rows', 'attachment', 'session', 'file'] } = {}) {
  const folder = path.join(run.staging, `in-${++run.count}`)
  await fs.promises.mkdir(folder, { recursive: true, mode: 0o700 })
  const named = role => role === 'header' || roles.includes(role) ? entry.parts.filter(part => part.role === role) : []
  const [first] = named('header')
  if (!first) fail('altered', 'a package has no header')
  let header
  try {
    header = JSON.parse((await whole(run, first)).toString('utf8')).header
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  if (header?.threadId !== entry.id || header.fingerprint !== entry.fingerprint) fail('altered', 'a package is not the one its manifest names')

  const pack = { id: entry.id, header, rows: [], runs: [], live: [], entry }
  for (const part of named('rows')) {
    const text = await whole(run, part)
    const file = path.join(folder, `${pack.rows.length}.ndjson`)
    await fs.promises.writeFile(file, text, { mode: 0o600 })
    pack.rows.push({ name: part.name, file, size: part.size })
    scan(text.toString('utf8'), pack)
  }
  const load = part => joinPieces(part, loader(run), run.keys)
  const stage = (role, put) => {
    let attempt = 0
    return twice(() => put(path.join(folder, `${role}-${++attempt}`), named(role)), run.patience)
  }
  const attachments = named('attachment')
  if (!attachments.every(({ name }) => header.attachments.includes(name.slice(0, name.lastIndexOf('.'))))) fail('unsafe_path', 'a package names a file that is none of its attachments')
  pack.staged = {
    // They never change, so those that are here already need no second way.
    attachment: await stage('attachment', async (to, list) => stageFiles(to, (await Promise.all(list.map(async part => copy || !await isHere(run, part) ? [part] : []))).flat(), load)),
    session: await stage('session', (to, list) => stageSessions(to, list, header.sessions.map(({ nativeId }) => nativeId), load)),
    file: await stage('file', (to, list) => stageFiles(to, list, load)),
  }
  return { ...pack, folder, texts: textsOf(pack.rows.map(({ file }) => file)) }
}

/** Some files of the folder of a thread, checked as in takeIn(). @param {{ name: string, size: number, blobs: string[] }[]} parts */
export const takeFiles = (run, parts) => twice(() => stageFiles(path.join(run.staging, `files-${++run.count}`), parts, part => joinPieces(part, loader(run), run.keys)), run.patience)

export const sizeOf = entry => entry.parts.reduce((sum, { size }) => sum + size, 0)

/** The name an attachment has here. In a copy its id is another one, and the ending stays. */
export function attachmentName(name, ids) {
  for (const [from, to] of ids) if (name.startsWith(`${from}.`)) return to + name.slice(from.length)
  return name
}

/**
 * What the server asks for each row on its way in.
 * @param {{ map: object, names: Map<string, string>, fields?: object, id: string, free: boolean }} how
 *   fields: title, pin and the like as they shall be; free: the thread has a folder of its own here
 */
export const fromPackage = ({ map, names, fields, id, free }) => (table, row, known) => {
  let next = row
  if (table === THREADS) {
    const payload = JSON.parse(row.payload_json)
    if (row.thread_id === id) {
      for (const [name, value] of Object.entries(fields ?? {})) {
        // These two are left out where they are not set, the others may be null.
        if (value === null && (name === 'tags' || name === 'titleRenamed')) delete payload[name]
        else if (value !== null || name in payload) payload[name] = value
      }
    }
    // Without a project it works in its own folder, with one in that of the project. One that is here stays where it is.
    if (!known) payload.worktreePath = free ? TOKEN_FOLDER : null
    next = { ...row, payload_json: JSON.stringify(payload) }
  }
  return renameAccounts(map.fromPackage(table, next, known), names)
}
