// Cloud Sync: files of a thread without a project that have not reached this PC yet, although the thread has. Its folder
// may be closed to us, another program may keep a file, the power may go in the middle.
//
// Until such a file is here, the one that lies in its place is the old one. It must not go back into the cloud as if it
// were the newest: the other PC knows it and would put it over its own. So each thread keeps in its header
//   owed    [{ name, size, blobs, line?, via?, unseen? }], as the manifest lists them: the files of the version that counts
//           here and whose content is not here. unseen: from a version this PC has only heard of; its own file may be newer
//   files   { name: SHA-256 }: the state of each file when it last came from the cloud or went there, and `lines` where
//           that comes from (lines.mjs)
//   unmet   this PC has the thread but no notes from this cloud, and has not looked yet what the others have put into it
// A save leaves them in the cloud as they are, and every fetch tries them again (finishRest in bring.mjs). When the user
// has changed the file here meanwhile, both stay, as with any other file.
//
// Void Code up to void.12 has no such note and sends the old file, without a line. Then what is here stays beside it.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { blobName, blobPath, pieces } from './blobs.mjs'
import { arrived, folded, isBehind, lineIn, notesOf, withNotes } from './lines.mjs'
import { hasOwnFiles, isUp, takeFiles } from './pack.mjs'
import { locator, placeFolder } from './scratch.mjs'
import { leading, relate } from './versions.mjs'

/** Parts of a package that are not whole in the cloud, or were never sound. The others still count. */
const UNREADY = new Set(['truncated', 'altered', 'swapped', 'not_ours', 'other_vault', 'unsafe_path'])

/** The files of a thread's own folder in an entry of a manifest. */
export const fileParts = entry => (entry?.parts ?? []).filter(({ role }) => role === 'file').map(part => {
  const { name, size, blobs, via } = part, line = lineIn(part)
  return { name, size, blobs, ...(line ? { line } : {}), ...(typeof via === 'string' ? { via } : {}) }
})
export const owes = st => (st?.header.owed?.length ?? 0) > 0

const noteFiles = (run, id, change) => {
  const { header } = run.state.thread(id)
  run.state.putThread(id, { header: { ...header, ...change(header) } })
}

/** SHA-256 of a file here when it holds what the cloud has under these names, else null. */
async function sameAs(run, { size, blobs }, file) {
  if ((await fs.promises.stat(file).catch(() => null))?.size !== size) return null
  const hash = crypto.createHash('sha256')
  let at = 0
  try {
    for await (const piece of pieces(fs.createReadStream(file))) {
      await run.pace()
      if (blobName(piece, run.keys) !== blobs[at++]) return null
      hash.update(piece)
    }
  } catch (error) {
    if (run.over()) throw error
    return null
  }
  return at === blobs.length ? hash.digest('hex') : null
}

/**
 * What a thread still waits for. What lies in its folder by now, whoever put it there, is struck off, and what the file
 * here was made from too.
 */
export async function stillOwed(run, id) {
  const { state } = run
  const st = state.thread(id)
  if (!owes(st)) return []
  if (!await hasOwnFiles(run, st.header.place)) {
    noteFiles(run, id, () => ({ owed: [] }))
    return []
  }
  const locate = locator(st.header.place.folder), noteOf = notesOf(st.header), here = {}, left = []
  for (const part of st.header.owed) {
    const file = await locate(part.name), note = noteOf(part.name)
    const hash = file && await sameAs(run, part, file)
    if (hash) here[part.name] = arrived({ ...part, hash }, note)
    else if (!file || !part.line || !note?.line.includes(part.line[0])) left.push(part)
  }
  if (left.length < st.header.owed.length) noteFiles(run, id, header => ({ ...withNotes(header, here), owed: left }))
  return left
}

/**
 * Loads files a thread waits for. One that brings nothing new is struck off: what is here was made from it.
 * @returns {Promise<{ staged: object[], error: Error|null }>}  error: why some are missing, the cloud has not all of them
 */
export async function loadOwed(run, id, parts) {
  let staged = [], error = null
  try {
    staged = await takeFiles(run, parts)
  } catch (whole) {
    if (run.over() || !UNREADY.has(whole?.code)) throw whole
    for (const part of parts) {
      try {
        staged.push(...await takeFiles(run, [part]))
      } catch (one) {
        if (run.over() || !UNREADY.has(one?.code)) throw one
        error ??= one
      }
    }
  }
  const { header } = run.state.thread(id)
  const locate = locator(header.place.folder), noteOf = notesOf(header), old = new Set()
  for (const file of staged) if (isBehind(file, noteOf(file.name)) && await locate(file.name)) old.add(file.name)
  if (old.size > 0) noteFiles(run, id, ({ owed }) => ({ owed: owed.filter(({ name }) => !old.has(name)) }))
  return { staged: staged.filter(({ name }) => !old.has(name)), error }
}

/** Says which files of a thread are not here yet, and which ones of this PC lie beside the new ones. `unsure`: see placeFolder() */
export function reportFiles(run, id, { backups = [], unsure = [], blocked = [] }) {
  const { info, entry } = run.state.thread(id), by = entry?.info.by, names = files => files.map(file => path.basename(file))
  run.report.add('files', {
    thread: id, title: info.title ?? '', aside: names(backups), blocked: blocked.map(name => path.posix.basename(name)),
    ...(unsure.length > 0 ? { unsure: names(unsure), from: by?.id === run.device.id ? null : by?.name ?? null } : {}),
  })
}

/** Puts loaded files into the folder of a thread. Whatever finds no place there stays noted. `more`: see placeFolder() */
export async function placeOwed(run, id, staged, more) {
  const { header } = run.state.thread(id)
  const result = await placeFolder(header.place.folder, staged, header, more)
  run.at('files:placed')
  const done = new Set(staged.map(({ name }) => name).filter(name => !result.blocked.includes(name)))
  noteFiles(run, id, now => ({ ...withNotes(now, result.notes), owed: (now.owed ?? []).filter(({ name }) => !done.has(name)) }))
  return result
}

/** Names of a package, by which nothing is a file twice, nor a file and a folder. */
function names() {
  const files = new Set(), folders = new Set()
  const above = parts => parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('/'))
  return {
    add(name) {
      files.add(folded(name))
      for (const folder of above(folded(name).split('/'))) folders.add(folder)
    },
    clash: name => files.has(folded(name)) || folders.has(folded(name)) || above(folded(name).split('/')).some(folder => files.has(folder)),
  }
}

/** The files that go along, but not those in the place of these parts. */
export function without(collected, parts) {
  if (parts.length === 0) return collected
  const taken = names()
  for (const { name } of parts) taken.add(name)
  return { ...collected, files: collected.files.filter(({ role, name }) => role !== 'file' || !taken.clash(name)) }
}

/**
 * Files another program keeps for itself while the thread is saved, and which are new or may have been changed since the
 * cloud has them. Without them the thread is not saved: nobody would look at them again until it goes on.
 * @param {{ folder: { skipped: object[] }|null }} collected  from collect() of pack.mjs
 * @returns {string[]}  their names
 */
export function heldChanges(run, id, { folder }) {
  const { header, entry } = run.state.thread(id), noteOf = notesOf(header)
  const owed = new Set((header.owed ?? []).map(({ name }) => folded(name))), listed = new Set(fileParts(entry).map(({ name }) => folded(name)))
  const isSame = ({ name, held }) => listed.has(folded(name)) && noteOf(name)?.stat?.every((value, at) => value === held[at])
  return (folder?.skipped ?? []).filter(file => file.held && !owed.has(folded(file.name)) && !isSame(file)).map(({ name }) => name)
}

/**
 * What a save takes along of the folder of a thread: not the old state of a file that has not arrived yet, but the newer
 * one the cloud has. The same for a file this PC may not read now: it is not deleted, so what the cloud has of it stays.
 * @param {{ files: object[], left: object[], folder: { skipped: object[] }|null }} collected  from collect() of pack.mjs
 * @returns {Promise<{ collected: object, owed: object[] }>}
 */
export async function withOwed(run, id, collected) {
  const owed = await stillOwed(run, id)
  if (!collected.folder) return { collected, owed }
  const closed = collected.folder.skipped.filter(({ reason }) => reason === 'unreadable').map(({ name }) => folded(name))
  const unread = closed.length === 0 ? [] : fileParts(run.state.thread(id).entry).filter(({ name }) => closed.some(other => folded(name) === other || folded(name).startsWith(`${other}/`)))
  const taken = names(), carried = []
  for (const { name } of owed) taken.add(name)
  const isThere = async ({ blobs }) => {
    for (const blob of blobs) if (!await isUp(run, blobPath(blob))) return false
    return true
  }
  // One that is gone from the cloud cannot be listed. The old one does not go in its place either.
  for (const part of owed) if (await isThere(part)) carried.push(part)
  for (const part of unread) {
    if (taken.clash(part.name) || !await isThere(part)) continue
    taken.add(part.name)
    carried.push(part)
  }
  const { files } = without(collected, [...owed, ...carried])
  return { collected: { ...collected, files: [...files, ...carried.map(({ unseen: _, ...part }) => ({ role: 'file', ...part }))] }, owed }
}

/**
 * A version this PC knows as its own, or as an older one of its own, but whose files it has never compared: another PC
 * was the first with it in a new cloud, or the notes of this PC are lost. From now on they are owed like any others.
 * @param {object[]} versions  those of the cloud
 */
export async function noteUnmet(run, id, versions) {
  const { state } = run
  const st = state.thread(id)
  if (!st?.header.unmet) return false
  const own = { clock: st.clock, fingerprint: st.fingerprint, info: st.info }
  const held = versions.filter(version => version.entry && !version.info.deleted && ['same', 'fetch'].includes(relate(version, own)))
  const [newest] = held.length ? leading(held) : []
  const owed = newest && await hasOwnFiles(run, st.header.place) ? fileParts(newest.entry).map(part => ({ ...part, unseen: true })) : []
  noteFiles(run, id, () => ({ unmet: false, owed }))
  return owed.length > 0
}

/**
 * Notes of Void Code up to void.12, which did not keep what had not found its place. So each file of the entry a thread
 * has in the cloud is compared once with the one here.
 */
export function readFormerNotes(state) {
  for (const { id, entry, header } of state.threads()) {
    if (entry && header.lines === undefined && header.place?.own && !state.begun(`import:${id}`)) noteFiles({ state }, id, () => ({ lines: {}, owed: fileParts(entry).map(part => ({ ...part, unseen: true })) }))
  }
}
