// Cloud Sync: how a version from the cloud comes into this PC, and what happens when both PCs went on with a thread.
//
// Nothing that somebody wrote may go. So a thread here is only replaced by a version that has all of it, or after its
// own version went into a thread of its own, the copy "Name (from Laptop, Dec 27, 2:05 PM)". The rules, and why they are as they are:
//   - Every PC takes the same version as the winner (versions.mjs) and makes the same copy of the other one: its ids and
//     its counters come only from what it was made of.
//   - Forks that show turns of a version that becomes a copy have to show the copy before the turns go.
//   - Side chats and subagents that stay here, or stay deleted here, make no version of our own. If they did, two PCs
//     would send each other versions for ever. Those the other PC knows nothing of do: it has to hear of them.
//   - Whatever is written is noted at once (`written` below). Whatever was begun is noted before.
import fs from 'node:fs'
import path from 'node:path'
import { advance, isHere, isKnown, lookAt, note, versionOf } from './look.mjs'
import { notesOf, outgoing, withNotes } from './lines.mjs'
import { placeSessions } from './native-claude.mjs'
import { fileParts, loadOwed, noteUnmet, placeOwed, reportFiles, stillOwed, without } from './owed.mjs'
import { attachmentName, atRest, CLAUDE, foldersOf, fromPackage, hasOwnFiles, matchAccounts, placing, refusalOf, stageHere, takeFiles, takeIn, takeOut } from './pack.mjs'
import { samePath } from './paths.mjs'
import { claimFolder, openPlaces, placeFolder, putFile } from './scratch.mjs'
import { copyClock, isCopied, leading, mergeHeads, relate, remember, short } from './versions.mjs'
import { merge } from './vector.mjs'

/** Why a thread cannot come in now, in the same shape as a refusal of the server. */
export class NotNow extends Error {
  /** @param {string|null} [other]  title of the fork that is in the way @param {string[]} [names]  files that are */
  constructor(reason, detail = null, other = null, names = undefined) {
    super(`Cloud Sync cannot do that now: ${reason}`)
    this.name = 'NotNow'
    Object.assign(this, { reason, detail, other, names })
  }
}
export const reasonOf = error => error instanceof NotNow ? { reason: error.reason, detail: error.detail, other: error.other, names: error.names } : refusalOf(error)
const isRefused = (error, reason, detail) => {
  const refused = refusalOf(error)
  return refused?.reason === reason && (detail === undefined || refused.detail === detail)
}

// ---- where it goes ----

const slug = title => title.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'thread'

/** The project here for one of the cloud, made when only its folder was chosen. `folder` null: it goes on without one. */
async function projectFor(run, id) {
  const { state, bridge, host } = run
  const scratch = async () => {
    const found = run.projects.find(({ folder }) => samePath(folder, host.scratchRoot))
    if (found) return { project: found.projectId, folder: null }
    await fs.promises.mkdir(host.scratchRoot, { recursive: true })
    const { projectId } = await bridge.ensureProject({ folder: host.scratchRoot, title: 'No project' })
    run.projects = await bridge.listProjects()
    return { project: projectId, folder: null }
  }
  if (id === null) return scratch()
  const mapped = state.project(id)
  if (mapped && mapped.folder === null) return scratch()
  const same = run.projects.find(({ projectId }) => projectId === (mapped?.project ?? id))
  if (same) {
    if (!mapped) state.putProject(id, { folder: same.folder, project: same.projectId })
    return { project: same.projectId, folder: same.folder }
  }
  if (!mapped) throw new NotNow('project_unmapped', id)
  if (!(await fs.promises.stat(mapped.folder).catch(() => null))?.isDirectory()) throw new NotNow('folder_missing', id)
  const { projectId } = await bridge.ensureProject({ folder: mapped.folder, title: run.cloudProjects.get(id)?.title ?? path.basename(mapped.folder) })
  run.projects = await bridge.listProjects()
  state.putProject(id, { folder: mapped.folder, project: projectId })
  return { project: projectId, folder: mapped.folder }
}

/** Where a thread that is new here works. One without a project gets a folder, the same one when it is tried again. */
async function newPlace(run, info, key) {
  const { state, host } = run
  const { project, folder } = await projectFor(run, info.project ?? null)
  if (folder !== null) return { project, folder, former: [], own: false }
  const begun = state.begun(`folder:${key}`)
  if (begun && (await fs.promises.stat(begun).catch(() => null))?.isDirectory()) return { project, folder: begun, former: [], own: true }
  const claimed = await claimFolder(host.scratchRoot, slug(info.title ?? ''))
  state.begin(`folder:${key}`, claimed)
  return { project, folder: claimed, former: [], own: true }
}

// ---- out of the cloud ----

const INCOMPLETE = new Set(['truncated', 'altered', 'swapped', 'not_ours', 'other_vault'])
/**
 * The package of a version. Every PC packs the same content a little differently, and each lists its own files: when
 * some of one PC are missing or damaged in the cloud, those of another will do.
 */
async function takeVersion(run, version, options) {
  const others = (run.cloud.get(version.entry.id) ?? []).filter(({ fingerprint, info }) => fingerprint === version.fingerprint && !info.deleted === !version.info.deleted)
  let first
  for (const entry of new Set([version, ...others].map(({ entry }) => entry))) {
    try {
      return await takeIn(run, entry, options)
    } catch (error) {
      if (run.over() || !INCOMPLETE.has(error?.code)) throw error
      first ??= error
    }
  }
  throw first
}

// ---- into the server ----

/** Hands a package to the server; a fork whose source is here only as a copy goes to that copy. */
async function apply(run, pack, options) {
  const { state, bridge, signal } = run
  const names = new Set(pack.header.needs)
  const sources = state.copies().map(({ version }) => version).filter(version => version.fingerprint !== pack.header.fingerprint && version.threadIds.some(id => names.has(id)))
  const attempts = [options.sources ?? [], ...sources.map(source => [source]), ...(sources.length > 1 ? [sources] : [])]
  await run.beforeWriting()
  let first
  for (const attempt of attempts) {
    try {
      return await atRest(run, () => bridge.applyPackage({ ...options, header: pack.header, sections: pack.texts, sources: attempt, ...(signal ? { signal } : {}) }))
    } catch (error) {
      if (!refusalOf(error)) run.at('apply:failed')
      if (!isRefused(error, 'source_missing')) throw error
      first ??= error
    }
  }
  throw first
}

const PLACED = Symbol('attachments')
/** Attachments go in before the rows that show them. They never change, so one that is there already is the same. */
async function placeAttachments(run, pack, ids) {
  if (pack[PLACED]) return
  for (const { name, ...file } of pack.staged.attachment) await putFile(run.host.attachments, { name: attachmentName(name, ids), ...file })
  run.attachments = undefined
  pack[PLACED] = true
}

/** The memory a thread goes on with: Claude's sessions. */
async function placeMemory(run, id, pack, place) {
  const { state } = run
  const st = state.thread(id)
  const { configDir } = foldersOf(run, place, st.header.accounts[st.info.providerInstanceId] ?? st.info.providerInstanceId)
  const sessions = pack.header.sessions.filter(({ driver }) => driver === CLAUDE).map(({ nativeId }) => ({ id: nativeId, cwd: place.folder }))
  if (pack.staged.session.length && configDir) await placeSessions({ configDir, sessions, files: pack.staged.session })
  state.finish(`rest:${id}`)
}

/**
 * What of a thread has not come yet although its rows are here. Its memory only while nobody has gone on with it. Its
 * files also afterwards: they are what the version it goes on from had (owed.mjs). Throws why they have to wait.
 */
export async function finishRest(run, id) {
  const { state, bridge } = run
  const begun = state.begun(`rest:${id}`)
  if (!isHere(run, id) || !isKnown(state.thread(id))) return state.finish(`rest:${id}`)
  // At work now: whether somebody goes on with it shows the next look.
  const refused = run.refused.get(id)
  if (refused) {
    if ((await stillOwed(run, id)).length > 0) throw new NotNow(refused.reason, refused.detail)
    return
  }
  const st = state.thread(id)
  const memory = begun !== null && st.fingerprint === begun.fingerprint && st.entry !== null && (st.local === null || st.revision === await bridge.revision(id))
  if (!memory) state.finish(`rest:${id}`)
  let owed = await stillOwed(run, id)
  if (!memory && owed.length === 0) return
  const quiet = await bridge.quietState(id), isViewed = await bridge.isViewed(id)
  if (quiet || isViewed) {
    if (owed.length === 0) return
    throw isViewed ? new NotNow('viewed') : new NotNow(quiet.reason, quiet.detail)
  }
  let first = null
  if (memory) {
    try {
      const pack = await takeIn(run, st.entry, { roles: ['session'] })
      // Its next message has to start from the file.
      await bridge.detach(id)
      await placeMemory(run, id, pack, st.header.place)
    } catch (error) {
      // Its files can still come.
      if (run.over() || owed.length === 0) throw error
      first = error
    }
  }
  if (owed.length > 0) {
    const open = await openPlaces(st.header.place.folder, owed.map(({ name }) => name))
    const closed = owed.filter(({ name }) => !open.has(name)).map(({ name }) => name)
    owed = owed.filter(({ name }) => open.has(name))
    if (closed.length > 0) reportFiles(run, id, { blocked: closed })
    if (owed.length > 0) {
      const { staged, error } = await loadOwed(run, id, owed)
      const placed = await placeOwed(run, id, staged)
      if (placed.backups.length > 0 || placed.blocked.length > 0 || closed.length > 0) reportFiles(run, id, { ...placed, blocked: [...closed, ...placed.blocked] })
      first ??= ['ENOSPC', 'EDQUOT'].includes(placed.error?.code) ? placed.error : error
    }
  }
  if (first) throw first
}

const accountsFor = (run, info, before) => {
  const { names, missing } = matchAccounts(info.accounts, run.host.accounts, before)
  return { names, missing, named: Object.fromEntries(names) }
}

// ---- a thread of its own ----

const SHORT_TIME = {
  de: new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }),
  en: new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }),
}
/**
 * "Plan (vom Laptop, 27.12., 14:05)": which PC, and when it last went on there. With the day, because the title stays;
 * and two copies of the same thread from the same PC are told apart by it.
 */
export function copyTitle({ title, by, updatedAt }, language) {
  const name = by?.name ?? '?'
  const pc = name.length > 24 ? `${name.slice(0, 23).trimEnd()}…` : name
  const at = Date.parse(updatedAt ?? '')
  // Newer versions of Node put a narrow space before "PM", which nobody can search for.
  const when = Number.isNaN(at) ? '' : `, ${SHORT_TIME[language === 'de' ? 'de' : 'en'].format(at).replace(/[\u202f\u00a0]/g, ' ')}`
  return `${title ?? ''} (${language === 'de' ? 'vom' : 'from'} ${pc}${when})`.trim()
}

/**
 * The files for the copy of the thread that is here. In the place of those that have not arrived yet come the ones of
 * the cloud; when they are not whole there either, the older ones will do.
 */
async function stageOwn(run, own) {
  const owed = await stillOwed(run, own.id)
  let newer = []
  try {
    if (owed.length > 0) newer = await takeFiles(run, owed)
  } catch (error) {
    if (run.over() || !INCOMPLETE.has(error?.code)) throw error
  }
  const staged = await stageHere(run, own, collected => without(collected, newer)), noteOf = notesOf(run.state.thread(own.id).header)
  staged.file = [...staged.file.map(file => ({ ...file, ...outgoing(file.hash, noteOf(file.name)) })), ...newer]
  return { staged, parts: newer.length ? owed : [] }
}

/** Makes the copy of a version, once. `own`: it is the one that is here. */
async function bringCopy(run, version, { own = null } = {}) {
  const { state } = run
  const known = state.copy(version.fingerprint)
  if (known) return known.version
  const pack = own ?? await takeVersion(run, version, { copy: true })
  let parts = pack.entry ? fileParts(pack.entry) : []
  if (own) {
    const mine = await stageOwn(run, own)
    pack.staged = mine.staged
    parts = mine.parts
  }
  const st = own && state.thread(own.id)
  const { names, missing, named } = accountsFor(run, version.info, st?.header.accounts)
  // In a folder the user chose it goes on beside the first one, as in a project.
  const place = st && !await hasOwnFiles(run, st.header.place) ? { ...st.header.place, former: [] } : await newPlace(run, version.info, version.fingerprint)
  const { map } = foldersOf(run, place)
  const { header } = pack
  // Only for a fork that shows its turns.
  const isShell = header.deleted === true
  const title = copyTitle(version.info, run.language)
  const clock = copyClock(version.fingerprint)
  const info = { ...version.info, title, titleRenamed: true, by: version.info.by, stamps: {}, past: [], copied: [], copyOf: version.fingerprint, deleted: undefined }
  let copyId, files = { lines: {} }
  /** Puts them into its folder. One that finds no place there has to be in the cloud, or there is no copy yet. */
  const fillFolder = async () => {
    const { notes, blocked, error } = await placeFolder(place.folder, pack.staged.file)
    const inCloud = new Map(parts.map(part => [part.name, part]))
    if (blocked.some(name => !inCloud.has(name))) throw error ?? new NotNow('changed')
    files = { ...withNotes({}, notes), owed: blocked.map(name => inCloud.get(name)) }
  }
  const record = result => state.atomically(() => {
    state.finish(`import:${result.threadId}`)
    state.finish(`folder:${version.fingerprint}`)
    state.putCopy(version.fingerprint, result.threadId, { fingerprint: header.fingerprint, threadIds: header.threadIds, sessions: header.sessions })
    if (result.deletedHere.includes(result.threadId)) return
    if (result.rows === 0) return
    run.report.add(isShell ? 'needed' : 'copied', { thread: result.threadId, title, from: version.info.by?.name ?? null, original: version.info.title ?? null, missing })
    state.putThread(result.threadId, { clock, fingerprint: version.fingerprint, local: null, revision: result.revision, info, header: { threadIds: [], runs: [], place, accounts: named, files: {}, kept: [], ...files }, deleted: isShell ? 'shell' : null })
    if (files.owed?.length > 0) reportFiles(run, result.threadId, { blocked: files.owed.map(({ name }) => name) })
  })
  const result = await apply(run, pack, {
    projectId: place.project, copy: { title }, base: null, place: placing(run, null), fromPackage: fromPackage({ map, names, id: header.threadId, free: place.own }),
    placeFiles: async placed => {
      copyId = placed.threadId
      if (isHere(run, copyId)) return
      const note = () => state.begin(`import:${copyId}`, { turns: pack.runs.length, original: version.info.title ?? null, clock, info, header: { accounts: named, ...files }, entry: null, sent: 0 })
      note()
      if (!pack[PLACED] && place.own && pack.staged.file.length) {
        await fillFolder()
        note()
      }
      await placeAttachments(run, pack, placed.attachments)
    },
    onStep: (step, done) => {
      if (step === 'written') record(done)
      run.at(`copy:${step}`)
    },
  }).catch(error => {
    if (copyId && refusalOf(error)) state.finish(`import:${copyId}`)
    throw error
  })
  if (result.rows === 0) record(result)
  if (result.deletedHere.includes(result.threadId)) return state.copy(version.fingerprint).version
  run.listed.set(result.threadId, { threadId: result.threadId, title, deleted: isShell, revision: result.revision })
  if (isShell) return state.copy(version.fingerprint).version
  if (result.rows > 0) {
    const out = await takeOut(run, result.threadId)
    note(run, out)
  } else await lookAt(run, result.threadId)
  return state.copy(version.fingerprint).version
}

// ---- room for the version that won ----

/** Throws unless nothing of a thread runs and nobody looks at it: better before anything is changed than in the middle. */
async function mustRest(run, id, fork = null) {
  const { bridge } = run
  if (await bridge.isViewed(id)) throw new NotNow('viewed', null, fork)
  await atRest(run, async () => {
    const quiet = await bridge.quietState(id)
    if (quiet) throw Object.assign(new Error(quiet.reason), { name: 'VoidSyncBridgeRefused', ...quiet })
  })
}

/**
 * The version here goes on as a copy, with the forks that show its turns, and `pack` can take its place.
 * @returns {Promise<string|null>}  the folder of the copy when it has files of its own
 */
async function makeRoom(run, id, pack) {
  const { state, bridge } = run
  const st = state.thread(id)
  const kept = new Map(pack.runs.map(([run, message]) => [run, message]))
  const own = new Set(st.header.runs.map(([run]) => run))
  const forks = state.threads().filter(fork => fork.id !== id && isKnown(fork) && isHere(run, fork.id) &&
    Object.entries(fork.header.shown ?? {}).some(([run, message]) => own.has(run) && kept.get(run) !== message))
  await mustRest(run, id)
  for (const fork of forks) await mustRest(run, fork.id, fork.info.title)
  if (forks.some(({ id }) => run.refused.has(id))) throw new NotNow('busy')

  // Threads that only stay here belong into the copy too. Otherwise it is made of the same bytes as on every other PC.
  const fromCloud = st.local !== st.fingerprint && st.header.kept.length === 0 && st.sent === 1
  const mine = fromCloud ? null : await takeOut(run, id)
  if (mine && mine.header.revision !== st.revision) throw new NotNow('changed')
  const version = mine ? { fingerprint: mine.header.fingerprint, info: st.info } : versionOf(st)
  const source = await bringCopy(run, version, { own: mine })
  run.at('room:copied')

  for (const { id: forkId } of forks) {
    const { st: fork, refused } = await lookAt(run, forkId)
    if (refused) throw new NotNow(refused.reason, refused.detail)
    const out = await takeOut(run, forkId)
    const names = new Map(Object.entries(fork.header.accounts))
    const { map } = foldersOf(run, fork.header.place)
    const result = await apply(run, out, {
      projectId: fork.header.place.project, base: { fingerprint: out.header.fingerprint, revision: out.header.revision, info: out.header.info },
      place: placing(run, fork), fromPackage: fromPackage({ map, names, id: forkId, free: fork.header.place.own }), sources: [source],
      onStep: step => run.at(`fork:${step}`),
    })
    // The other PC may have it at an older copy of this version.
    if (result.rows > 0) await lookAt(run, forkId)
  }

  // They went into the copy, and the other version has no place for them: a side chat would show a turn that is gone.
  const theirs = new Set(pack.live)
  const only = st.header.live.filter(own => own !== id && !theirs.has(own))
  if (only.length > 0) {
    state.begin(`room:${id}`, { runs: st.header.runs })
    for (const nested of only) {
      await atRest(run, () => bridge.deleteThread(nested))
      run.at('room:deleted')
    }
  }
  const { refused } = await lookAt(run, id)
  if (refused) throw new NotNow(refused.reason, refused.detail)
  if (state.thread(id).fingerprint !== st.fingerprint) throw new NotNow('changed')
  const place = state.thread(state.copy(version.fingerprint).thread)?.header.place
  return place && await hasOwnFiles(run, place) ? place.folder : null
}

// ---- one version for another ----

/**
 * The title of the thread both PCs went on with, when what comes in is the other PC's version of it: that one has sorted
 * it out, and here it would look like any new thread. null on a PC to which both of them are new.
 */
function originalOf(run, id, { copyOf }) {
  if (!copyOf) return null
  for (const [other, versions] of run.cloud) {
    if (other === id || !isHere(run, other) || !versions.some(({ info }) => info.copied?.includes(short(copyOf)))) continue
    return run.report.items.some(({ what, thread }) => what === 'fetched' && thread === other) ? null : run.state.thread(other)?.info.title ?? null
  }
  return null
}

const versionFields = heads => Object.fromEntries(Object.entries(heads).filter(([name]) => name !== 'stamps'))

/** Puts a version into the place of the thread that is here, or where there is none yet. */
async function replace(run, id, version, pack, { clock, heads, past, copied, copy = null }) {
  const { state } = run
  const before = state.thread(id)
  const here = isHere(run, id) ? before : null
  // One that was deleted together with its project needs a new place.
  const known = here ?? (isKnown(before) && run.listed.has(id) && run.projects.some(({ projectId }) => projectId === before.header.place?.project) ? before : null)
  const place = known?.header.place ?? await newPlace(run, version.info, id)
  const { names, missing, named } = accountsFor(run, version.info, known?.header.accounts)
  const { map } = foldersOf(run, place)
  const info = { ...version.info, ...heads, past, copied }
  const next = { clock, fingerprint: version.fingerprint, info, entry: pack.entry, sent: 1, lost: 0, deleted: pack.header.deleted ? 'shell' : null }
  // All of them are missing until each has found its place (owed.mjs).
  const owed = await hasOwnFiles(run, place) ? fileParts(pack.entry) : []
  const header = { accounts: named, files: known?.header.files ?? {}, lines: known?.header.lines ?? {}, owed, kept: [], place }
  state.begin(`import:${id}`, { ...next, header, runs: pack.runs, local: pack.header.fingerprint })
  let written = null
  try {
    written = await apply(run, pack, {
      projectId: place.project, restoreDeleted: run.listed.get(id)?.deleted === true, place: placing(run, known),
      base: here ? { fingerprint: here.local, revision: here.revision, info: { ...here.entry?.info, ...versionFields(mergeHeads(here.info, here.info).fields) } } : null,
      fromPackage: fromPackage({ map, names, fields: versionFields(heads), id, free: place.own }),
      placeFiles: placed => placeAttachments(run, pack, placed.attachments),
      placeSessions: async () => {
        run.at('import:placing')
        // Without them it goes on from its messages, and the next run tries again.
        const orLater = error => { if (run.over()) throw error }
        await placeMemory(run, id, pack, place).catch(orLater)
        if (owed.length === 0) return
        const placed = await placeOwed(run, id, pack.staged.file, { copy }).catch(orLater) ?? { blocked: owed.map(({ name }) => name) }
        // Nothing of the files here is lost, but whoever changed them has to know where they are now.
        if (placed.backups?.length > 0 || placed.blocked.length > 0) reportFiles(run, id, placed)
      },
      onStep: (step, result) => {
        if (step === 'written') {
          state.atomically(() => {
            state.putThread(id, {
              ...next, local: result.same ? pack.header.fingerprint : null, revision: result.revision,
              header: { ...header, threadIds: pack.header.threadIds, live: pack.live, needs: pack.header.needs, awaits: pack.header.awaits, shown: pack.header.shown,
                sessions: pack.header.sessions, runs: pack.runs, kept: result.kept },
            })
            for (const name of [`import:${id}`, `room:${id}`, `folder:${id}`]) state.finish(name)
            if (pack.staged.session.length > 0) state.begin(`rest:${id}`, { fingerprint: next.fingerprint, sessions: true })
            if (result.onlyHere.length > 0) state.begin(`more:${id}`)
            const original = here ? null : originalOf(run, id, info)
            run.report.add(pack.header.deleted || state.begun(`again:${id}`) ? 'needed' : here ? 'updated' : original !== null ? 'copied' : 'fetched', { thread: id, title: info.title ?? '', from: version.info.by?.name ?? null, missing, ...(original !== null ? { original } : {}) })
          })
          written = result
        }
        run.at(`import:${step}`)
      },
    })
  } catch (error) {
    if (run.over()) throw error
    if (!written) {
      // Only a refusal is certain to have changed nothing. After anything else the next look finds out.
      if (refusalOf(error)) state.finish(`import:${id}`)
      throw error
    }
    // The thread is here. What failed after it was only its files.
  }
  run.listed.set(id, { ...run.listed.get(id), threadId: id, title: info.title, deleted: pack.header.deleted === true, revision: written.revision })
  run.refused.delete(id)
  if (!pack.header.deleted && !written.same) await settleRest(run, id)
}

/** What a thread is here after a package came in that is not all of it: other side chats, or a copy as its source. */
export async function settleRest(run, id) {
  const { state } = run
  const more = state.begun(`more:${id}`) !== null
  const came = state.thread(id)
  const out = await takeOut(run, id)
  state.atomically(() => {
    const st = note(run, out, { come: came.local === null && out.header.revision === came.revision })
    if (more && st.fingerprint === came.fingerprint) advance(run, st)
    state.finish(`more:${id}`)
  })
}

/** Title, pin and the like from the other PC, for a thread whose content is the same. No version comes of it. */
async function applyHeads(run, id, heads) {
  const { state } = run
  const st = state.thread(id)
  if (await run.bridge.isViewed(id) || await run.bridge.quietState(id)) return
  const out = await takeOut(run, id)
  if (out.header.revision !== st.revision) return
  const { map } = foldersOf(run, st.header.place)
  const fields = versionFields(heads)
  await apply(run, out, {
    projectId: st.header.place.project, place: placing(run, st), base: { fingerprint: st.local, revision: st.revision, info: { ...st.entry?.info, ...versionFields(mergeHeads(st.info, st.info).fields) } },
    fromPackage: fromPackage({ map, names: new Map(Object.entries(st.header.accounts)), fields, id, free: st.header.place.own }),
    onStep: (step, result) => {
      if (step === 'written') state.putThread(id, { revision: result.revision, info: { ...state.thread(id).info, ...heads } })
      run.at(`heads:${step}`)
    },
  })
  if (heads.title !== st.info.title) run.report.add('renamed', { thread: id, title: heads.title, before: st.info.title })
}

// ---- which one ----

const LISTS = ['past', 'copied']
/** The lists of versions with the same content belong together. */
const joined = versions => Object.fromEntries(LISTS.map(list => [list, remember(versions.flatMap(({ info }) => info[list] ?? []))]))

/** What the cloud means for a thread. Reads nothing but the state. */
export function decide(run, id, { explicit = false, needed = false } = {}) {
  const st = run.state.thread(id)
  const listed = run.listed.get(id)
  const here = isHere(run, id) && isKnown(st)
  const cloud = (run.cloud.get(id) ?? []).map(version => ({ ...version, own: false }))
  if (listed?.deleted && st?.deleted !== 'shell' && !explicit) return { kind: cloud.some(({ info }) => !info.deleted) ? 'deleted_here' : 'nothing', cloud }
  const others = cloud.filter(({ info }) => !info.deleted)
  // Also what this PC had in the cloud before its database was set back, or before the thread went.
  if (st?.entry && !st.entry.info.deleted && (st.lost || !here)) others.push({ clock: st.entry.clock, fingerprint: st.entry.fingerprint, info: st.entry.info, entry: st.entry, own: false })
  if (!here && others.length === 0 && needed && (!listed || explicit)) others.push(...cloud)
  if (others.length === 0) return { kind: 'nothing', cloud }
  const own = here ? versionOf(st) : null
  const versions = own ? [own, ...others] : others
  const set = leading(versions)
  const [winner] = set
  const losers = set.slice(1)
  const same = versions.filter(version => version === winner || relate(version, winner) === 'same')
  const lists = joined(same)
  const clock = versions.reduce((all, version) => merge(all, version.clock), winner.clock)
  const heads = others.reduce((heads, { info }) => {
    const { fields, stamps } = mergeHeads(heads, info)
    return { ...fields, stamps }
  }, (({ fields, stamps }) => ({ ...fields, stamps }))(mergeHeads((own ?? winner).info, (own ?? winner).info)))
  return {
    kind: winner.own ? losers.length ? 'conflict' : 'keep' : !own ? 'new' : set.some(version => version.own) ? 'conflict' : 'newer',
    st, own, here, cloud, winner, losers, same, clock, heads, past: lists.past, copied: remember(lists.copied, ...losers.map(({ fingerprint }) => fingerprint)),
    changedHeads: own !== null && mergeHeads(own.info, heads).changed,
  }
}

/** Brings one thread to what the cloud and this PC have together. Throws why it cannot be done now. */
export async function settle(run, id, options = {}) {
  const { state } = run
  for (let attempt = 1; ; attempt++) {
    if (isHere(run, id)) {
      const { refused } = await lookAt(run, id)
      if (refused) run.refused.set(id, refused)
      else run.refused.delete(id)
    }
    const plan = decide(run, id, options)
    const { kind, st, winner, losers, clock, heads, same } = plan
    if (kind === 'nothing') return plan
    if (kind === 'deleted_here') throw new NotNow('deleted')
    const refused = run.refused.get(id)
    if (refused && kind !== 'keep') throw new NotNow(refused.reason, refused.detail)
    if (refused) return plan
    if (!winner.own && isHere(run, id)) await mustRest(run, id)
    try {
      if (winner.own) {
        for (const loser of losers) await bringCopy(run, loser)
        const now = state.thread(id)
        const info = { ...now.info, past: plan.past, copied: plan.copied }
        // The very same content is in the cloud already, from another PC: that one will do.
        const twin = !st.sent && same.find(version => version.entry && version.fingerprint === st.fingerprint)
        if (twin || now.lost || JSON.stringify([clock, info]) !== JSON.stringify([now.clock, now.info])) {
          state.putThread(id, { clock, info, lost: 0, ...(twin ? { entry: twin.entry, sent: 1 } : {}) })
        }
        if (plan.changedHeads) await applyHeads(run, id, heads).catch(error => { if (run.over() || !reasonOf(error)) throw error })
        // Its files are another matter: nobody has compared them with those of the version in the cloud.
        if (await noteUnmet(run, id, plan.cloud)) await finishRest(run, id)
        return plan
      }
      const pack = await takeVersion(run, winner)
      for (const loser of losers) if (!loser.own) await bringCopy(run, loser)
      const roomFor = async () => ({ copy: await makeRoom(run, id, pack), copied: remember(plan.copied, st.fingerprint) })
      const room = plan.own && (losers.some(({ own }) => own) || isCopied(plan.own, winner)) ? await roomFor() : { copied: plan.copied }
      try {
        await replace(run, id, winner, pack, { clock, heads, past: plan.past, ...room })
      } catch (error) {
        if (!isRefused(error, 'changed', 'fork')) throw error
        // It was deleted here, and a fork still shows other turns of it.
        if (!isHere(run, id)) {
          if (options.needed) throw error
          await bringCopy(run, winner)
          return plan
        }
        await replace(run, id, winner, pack, { clock, heads, past: plan.past, ...await roomFor() })
      }
      return plan
    } catch (error) {
      if (run.over()) throw error
      const again = isRefused(error, 'changed') || (error instanceof NotNow && error.reason === 'changed')
      if (!again || attempt === 3) throw error
    }
  }
}

/**
 * A fork that shows turns this PC does not have, and that no version it could still get would bring:
 *   - The user deleted the source here, and T3 Code threw its turns away when no fork here showed them. The source comes
 *     in with the fork and goes again: from now on T3 Code keeps what the fork shows.
 *   - Both PCs went on with the source, and the other one has deleted its version. That one comes in as a copy nobody
 *     sees. So does one that would push turns out that another fork here shows.
 * @param {string[]} needs  its sources, those that others need first
 */
export async function settleWithSources(run, id, needs, options) {
  const { state } = run
  const back = []
  const come = async (source, bring) => {
    try {
      state.begin(`again:${source}`)
      back.unshift(source)
      await bring()
      run.at('again:here')
      return true
    } catch (error) {
      if (run.over() || !reasonOf(error)) throw error
      return false
    }
  }
  try {
    for (const need of needs) {
      const gone = run.listed.get(need)?.deleted === true
      if (gone && await come(need, () => settle(run, need, { explicit: true, needed: true }))) continue
      for (const version of run.cloud.get(need) ?? []) {
        if (version.info.deleted) await bringCopy(run, version)
        else if (gone && !state.copy(version.fingerprint)) {
          await bringCopy(run, version)
          await come(state.copy(version.fingerprint).thread, () => {})
        }
      }
    }
    return await settle(run, id, options)
  } finally {
    if (!run.over()) for (const source of back) await deleteAgain(run, source)
  }
}

/** Also at the next run after one that was cut off, unless somebody has gone on with the thread since. */
export async function deleteAgain(run, id) {
  const { state, bridge } = run
  const st = state.thread(id)
  const untouched = isKnown(st) && (st.sent || (st.info.copyOf && st.highest === 0))
  if (isHere(run, id) && untouched && st.revision === await bridge.revision(id)) {
    if (await bridge.isViewed(id) || await bridge.quietState(id)) return
    await bridge.deleteThread(id)
    run.at('again:deleted')
    run.listed.get(id).deleted = true
    state.putThread(id, { deleted: 'user' })
  }
  state.finish(`again:${id}`)
}
