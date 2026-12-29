// Cloud Sync: where a file of a thread without a project comes from, and by that whether one here may give way to it.
//
// The content alone does not say which of two files is newer: whoever sends the old one may have missed the new one, may
// have an older Void Code, or may have lost the notes. So each file in a manifest carries its line:
//   line  [id of this state, ids of the states before it, the newest first]
//   via   only on one without a line, or where that is what lies here: the PC with an older Void Code whose own file it was
// An id stands for one change, not for a content: a file that goes back to what it was gets a new one. void.11 and void.12
// send no line, and read past it.
//
// One rule holds wherever a file is replaced (judge): it goes without a word only when the new one says that it was made
// from exactly this state. Everything else stays beside it as a .void-backup. A file here that was made from what comes in
// stays where it is.
import crypto from 'node:crypto'

/** What Windows and macOS take for the same name; on Linux both can lie side by side. */
export const folded = name => name.normalize('NFC').toLowerCase()

/** So many states of one file, and of all files of a thread together. An older one than these is simply not known. */
const STATES = 60, STATES_OF_ALL = 20_000
const ID = /^[0-9a-f]{16}$/

/** The state of a file nobody knows anything of. Two PCs that begin with the same content begin with the same state. */
const rootOf = hash => hash.slice(0, 16)
const after = (hash, id) => crypto.createHash('sha256').update(`${hash} ${id}`).digest('hex').slice(0, 16)
const union = (...lines) => [...new Set(lines.flat())]

/** The line of a file from a manifest, or undefined when it has none, as with void.11 and void.12. */
export const lineIn = ({ line }) => Array.isArray(line) && line.length > 0 && line.length <= 1000 && line.every(id => typeof id === 'string' && ID.test(id)) ? line : undefined
export const cut = (line, files = 1) => line.slice(0, Math.max(4, Math.min(STATES, Math.floor(STATES_OF_ALL / Math.max(1, files)))))

/**
 * What a thread notes of a file: its state when it last came from the cloud or went there. `files` alone counts, void.12
 * writes only that.
 * @param {{ files?: Record<string, string>, lines?: Record<string, object> }} header  lines: by the folded name
 * @returns {(name: string) => { hash: string, line: string[], via?: string, stat?: [number, number] }|null}
 */
export function notesOf({ files = {}, lines = {} } = {}) {
  const hashes = new Map(Object.entries(files).map(([name, hash]) => [folded(name), hash]))
  return name => {
    const key = folded(name), hash = hashes.get(key)
    if (typeof hash !== 'string') return null
    const note = Object.hasOwn(lines, key) ? lines[key] : null
    return note?.hash === hash ? note : { hash, line: [rootOf(hash)] }
  }
}
/** The notes of a thread with these new ones, by the name of each file. One note for each file, however it is spelled. */
export function withNotes({ files = {}, lines = {} } = {}, notes = {}) {
  const now = new Set(Object.keys(notes).map(folded))
  return {
    files: { ...Object.fromEntries(Object.entries(files).filter(([name]) => !now.has(folded(name)))), ...Object.fromEntries(Object.entries(notes).map(([name, { hash }]) => [name, hash])) },
    lines: { ...lines, ...Object.fromEntries(Object.entries(notes).map(([name, note]) => [folded(name), note])) },
  }
}

/** The line of what lies here now, noted or changed since. */
export const lineHere = (hash, note) => !note ? [rootOf(hash)] : note.hash === hash ? note.line : union(after(hash, note.line[0]), note.line)
/** What goes into the cloud with a file, and what is noted of it. */
export const outgoing = (hash, note) => ({ line: lineHere(hash, note), ...(note?.via && note.hash === hash ? { via: note.via } : {}) })

/**
 * Whether what lies here was made from a file that comes in. `unseen`: from a version this PC never compared.
 * A line that begins with the mere content of its file is no proof: a PC with void.12 may have gone back to that content
 * after it had the one here, and nobody wrote it down. Then both stay.
 */
export const isBehind = (file, note) => note !== null && (file.hash === note.hash || (file.line ? file.line[0] !== rootOf(file.hash) && note.line.includes(file.line[0]) : file.unseen === true && note.line.includes(rootOf(file.hash))))
/** The same without its content, so only when it is the very state that is noted here. loadOwed() of owed.mjs asks again. */
export const isNoted = ({ line }, note) => line !== undefined && line[0] === note?.line[0]

/**
 * What becomes of a file here when another content comes in for it.
 * @param {{ hash: string, line?: string[], via?: string, unseen?: boolean }} file  the one that comes in
 * @param {object|null} note  of the one here (notesOf)
 * @param {string} hash  what lies here now
 * @returns {'replace'|'ahead'|'keep'}  replace: whoever sent it had this very state and went on from it; ahead: what is
 *   here went on from what comes in; keep: nobody can say, so both stay
 */
export function judge(file, note, hash) {
  if (file.line?.includes(lineHere(hash, note)[0])) return 'replace'
  if (isBehind(file, note)) return 'ahead'
  // The older Void Code there sent what lies here, so its own file was this one. Unless it goes back to a state from before.
  if (!file.line && file.via && note?.via === file.via && note.hash === hash && !note.line.includes(rootOf(file.hash))) return 'replace'
  return 'keep'
}

/** What is noted of a file that has come in, or that was here already with the same content. */
export function arrived({ hash, line, via }, note = null) {
  const from = via ?? (note?.hash === hash ? note.via : undefined)
  return { hash, line: cut(union(line ?? rootOf(hash), note?.line ?? [])), ...(from ? { via: from } : {}) }
}
