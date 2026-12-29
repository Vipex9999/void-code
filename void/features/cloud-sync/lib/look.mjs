// Cloud Sync: what has happened to the threads of this PC since the last look, and what that makes of their versions.
//
// Only a thread whose revision moved is read, and only another content makes another version: our own counter goes up by
// one. What came in from the cloud is no change of ours, however often a run was cut off on its way (`begun` below).
import fs from 'node:fs'
import { fileParts } from './owed.mjs'
import { refusalOf, takeOut } from './pack.mjs'
import { copyClock, remember, stampHeads } from './versions.mjs'

/** What the server says of a thread besides its content, as it goes into a manifest. The project here is only ours. */
const publicInfo = ({ projectId: _, ...info }) => info

const asSet = runs => new Set(runs.map(run => JSON.stringify(run)))
/** Whether all these turns are among the others, with the same message and state. */
const holds = (runs, some) => {
  const all = asSet(runs)
  return some.every(run => all.has(JSON.stringify(run)))
}
/**
 * Whether the thread went on from what it was. A side chat never goes from a thread, and a turn only when its side chat is
 * deleted; one that was taken back stays so. Otherwise this is an older state.
 */
const goesOn = (before, { header, runs, live }) => {
  const now = new Map(runs.map(([id, message, , status]) => [id, { message, status }]))
  const threads = new Set(header.threadIds), here = new Set(live)
  return before.threadIds.every(id => threads.has(id)) && before.runs.every(([id, message, thread, status]) => {
    const run = now.get(id)
    if (!run) return thread !== header.threadId && !here.has(thread)
    return run.message === message && (status !== 'rolled_back' || run.status === status)
  })
}

const headerOf = ({ header, live, runs, place }, before) => ({
  threadIds: header.threadIds, live, needs: header.needs, awaits: header.awaits, shown: header.shown, sessions: header.sessions, runs, place,
  accounts: before?.accounts ?? {}, files: before?.files ?? {}, kept: before?.kept ?? [], stays: before?.stays ?? null,
  ...Object.fromEntries(['lines', 'owed', 'unmet'].filter(name => before?.[name] !== undefined).map(name => [name, before[name]])),
})

/** Whether a row of the state says something about the content. One of a thread that was only deleted here does not. */
export const isKnown = st => Boolean(st?.fingerprint)
export const versionOf = st => ({ clock: st.clock, fingerprint: st.fingerprint, info: st.info, entry: st.sent ? st.entry : null, own: true })

/** Whether an import that was cut off got as far as writing the thread, and what this PC has then. */
function finishImport(run, out, st) {
  const { state, device } = run
  const id = out.header.threadId, name = `import:${id}`
  const begun = state.begun(name)
  if (!begun) return st
  state.finish(name)
  const { runs, turns, ...arrived } = begun
  if (turns !== undefined) {
    // A copy. Its names were not known before, and nobody had it.
    if (isKnown(st)) return st
    const whole = out.runs.length === turns
    // Its report ended with the power.
    run.report.add('copied', { thread: id, title: arrived.info.title ?? '', from: arrived.info.by?.name ?? null, original: begun.original ?? null, missing: [] })
    return state.putThread(id, {
      ...arrived, fingerprint: out.header.fingerprint, local: out.header.fingerprint, highest: whole ? 0 : 1,
      clock: whole ? arrived.clock : { ...arrived.clock, [device.id]: 1 }, header: headerOf(out, arrived.header),
    })
  }
  if (!holds(out.runs, runs) || (isKnown(st) && holds(st.header.runs, runs))) return st
  // Its session and its files come after the database, so they are not here yet (finishRest in bring.mjs).
  if (arrived.entry.parts.some(({ role }) => role === 'session')) state.begin(`rest:${id}`, { fingerprint: arrived.fingerprint, sessions: true })
  // void.11 did not note its files.
  arrived.header.owed ??= arrived.header.place?.own ? fileParts(arrived.entry) : []
  run.report.add(arrived.deleted ? 'needed' : isKnown(st) ? 'updated' : 'fetched', { thread: id, title: arrived.info.title ?? '', from: arrived.info.by?.name ?? null, missing: [] })
  return state.putThread(id, { ...arrived, header: headerOf(out, arrived.header), sent: 1, deleted: null, lost: 0 })
}

/**
 * Another cloud, or a new start in the same one: what was agreed there counts no more, but which older versions a thread
 * holds is as true as before. Without that every thread one PC went on with would be a conflict for the others.
 */
export function forgetCloud(state) {
  const before = new Map(state.allBegun().filter(({ name }) => name.startsWith('before:')).map(({ name, value }) => [name, value]))
  for (const st of state.threads()) {
    if (isKnown(st) && !st.deleted) before.set(`before:${st.id}`, { fingerprint: st.fingerprint, local: st.local, revision: st.revision, header: st.header, info: st.info })
  }
  state.forget()
  for (const [name, value] of before) state.begin(name, value)
}
/** What of it still holds for the thread as it is now. `header`: of its files, which nobody has compared in this cloud. */
function historyOf(run, out) {
  const { state } = run
  const name = `before:${out.header.threadId}`, now = out.header.fingerprint
  const before = state.begun(name)
  state.finish(name)
  const rests = before && (now === before.local || now === before.fingerprint || (before.local === null && before.revision === out.header.revision))
  // Without notes too: they may be lost, and what the cloud has may be newer than what is here.
  const { files, lines } = before?.header ?? {}
  const header = { ...(before ? { files: files ?? {}, lines: lines ?? {} } : { lines: {} }), ...(out.place.own ? { unmet: true } : {}) }
  // Set back meanwhile: it holds nothing of what it was.
  if (!before || (!rests && !goesOn(before.header, out))) return { header, stamps: {}, past: [], copied: [] }
  const { past, copied } = before.info
  return { header, stamps: stampHeads(before.info, publicInfo(out.header.info), run.now()), copied: copied ?? [], past: rests ? past ?? [] : remember(past, ...[before.fingerprint, before.local].filter(old => old && old !== now)) }
}

/** Writes down what a thread is now. `come`: it was just brought in, so nothing of it is a change made here. */
export function note(run, out, { come = false } = {}) {
  const { state, device } = run
  const { header } = out
  const id = header.threadId, now = header.fingerprint
  return state.atomically(() => {
    let st = state.thread(id)
    if (!come) st = finishImport(run, out, st)
    const fields = publicInfo(header.info)
    const me = { id: device.id, name: device.name }
    const common = { local: now, revision: header.revision, deleted: null, header: headerOf(out, isKnown(st) ? st.header : null) }
    const told = { ...fields, project: out.project, accounts: out.accounts, awaits: header.awaits }
    if (!isKnown(st)) {
      const { header: files, ...history } = historyOf(run, out)
      return state.putThread(id, { ...common, header: { ...common.header, ...files }, clock: { [device.id]: 1 }, highest: 1, fingerprint: now, info: { ...told, by: me, ...history }, entry: null, sent: 0, lost: 0 })
    }
    const info = { ...st.info, ...told, stamps: stampHeads(st.info, fields, run.now()) }
    const room = state.begun(`room:${id}`)
    if (come || now === st.local || now === st.fingerprint || (st.local === null && st.revision === header.revision) ||
      // Its side chats went into a copy and were deleted here, then something cut us off.
      (room && holds(room.runs, out.runs))) {
      // A copy that has just come in: only now is known what its content is here.
      return state.putThread(id, { ...common, info, ...(st.info.copyOf && st.local === null && st.entry === null ? { fingerprint: now } : {}) })
    }
    if (st.entry !== null && (st.lost || !goesOn(st.header, out))) {
      // The database was set back. What the cloud has from this PC is another version now, and counters mean nothing.
      return state.putThread(id, { ...common, clock: copyClock(now), fingerprint: now, info: { ...info, by: me, past: [], copied: [] }, sent: 0, lost: 1 })
    }
    return advance(run, st, { ...common, info })
  })
}

/** The next version of a thread, one more of ours. Its `local` is the content of it. */
export function advance(run, st, change = {}) {
  const { device, state } = run
  const number = Math.max(st.clock[device.id] ?? 0, st.highest) + 1
  const info = change.info ?? st.info, local = change.local ?? st.local
  return state.putThread(st.id, {
    ...change, local, fingerprint: local, clock: { ...st.clock, [device.id]: number }, highest: number, sent: 0,
    header: { ...(change.header ?? st.header), kept: [] },
    info: { ...info, by: { id: device.id, name: device.name }, past: remember(info.past, ...[st.fingerprint, st.local].filter(old => old && old !== local)), deleted: undefined },
  })
}

/**
 * Looks at one thread again.
 * @returns {Promise<{ st: object|null, refused: { reason: string, detail: string|null }|null }>}
 *   refused: it works, waits or is not loaded; `st` is what it was then
 */
export async function lookAt(run, id, revision) {
  const { state, bridge } = run
  const listed = run.listed.get(id)
  // A database that was set back counts its events anew, and could come to the same number with something else.
  const isSame = st => st.revision === revision && st.header.seen === listed.updatedAt
  const st = state.thread(id)
  if (!listed || listed.deleted) return { st, refused: null }
  if (st && !st.deleted && st.local !== null && !state.begun(`import:${id}`) && (revision === undefined ? st.revision === await bridge.revision(id) : isSame(st))) return { st, refused: null }
  try {
    const out = await takeOut(run, id, { known: isKnown(st) ? st : null })
    await fs.promises.rm(out.folder, { recursive: true, force: true })
    const next = note(run, out)
    // Only what the list itself said: something may have happened since.
    if (revision === out.header.revision) state.putThread(id, { header: { ...next.header, seen: listed.updatedAt } })
    return { st: state.thread(id), refused: null }
  } catch (error) {
    const refused = refusalOf(error)
    if (!refused) throw error
    return { st, refused }
  }
}

/** Looks at every thread of this PC. Fills run.listed and run.refused (id → why it cannot be read now). */
export async function lookAtAll(run) {
  const { state, bridge } = run
  run.projects = await bridge.listProjects()
  run.listed = new Map((await bridge.listThreads()).map(thread => [thread.threadId, thread]))
  run.refused = new Map()
  let done = 0
  for (const listed of run.listed.values()) {
    await run.pace()
    const st = state.thread(listed.threadId)
    if (listed.deleted) {
      for (const name of ['import', 'before']) state.finish(`${name}:${listed.threadId}`)
      // It was here and the user threw it away, also when this PC never had it in the cloud: it stays away.
      if (!st) state.putThread(listed.threadId, { clock: {}, fingerprint: '', info: {}, header: {}, deleted: 'user' })
      else if (!st.deleted) state.putThread(listed.threadId, { deleted: 'user' })
    } else {
      const { refused } = await lookAt(run, listed.threadId, listed.revision)
      if (refused) run.refused.set(listed.threadId, refused)
    }
    run.progress('look', ++done, run.listed.size, listed.title)
  }
}

/** After threads came in: they are known as they are now, and the next look does not have to read them again. */
export async function markSeen(run) {
  const { state, bridge } = run
  const left = await bridge.listThreads()
  // Some at a time: each time it is written the disk is waited for, and with it the whole server.
  while (left.length > 0) {
    await run.pace()
    state.atomically(() => {
      for (const { threadId, revision, updatedAt, deleted } of left.splice(0, 50)) {
        const st = deleted ? null : state.thread(threadId)
        if (isKnown(st) && st.local !== null && st.revision === revision && st.header.seen !== updatedAt) state.putThread(threadId, { header: { ...st.header, seen: updatedAt } })
      }
    })
  }
}

/** Whether a thread is here for the user, not deleted and not only the rest a fork needs. */
export const isHere = (run, id) => run.listed.get(id)?.deleted === false
