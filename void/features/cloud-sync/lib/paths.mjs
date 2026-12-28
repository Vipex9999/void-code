// Cloud Sync: folders are written differently on every PC. In a package they appear as placeholders, so that the same
// state gives the same fingerprint everywhere; on the way in they become this PC's folders again.
//
//   <void-cloud-sync>/folder       where the thread works: its project, its worktree or its folder without a project
//   <void-cloud-sync>/claude       Claude's folder for that place, below its projects folder (native-claude.mjs)
//   <void-cloud-sync>/attachments  Void Code's attachments
//
// The project and its worktrees are one place on purpose. A worktree never leaves its PC: the other one works in the
// project folder, and a placeholder of its own would come back from there as another one, which would look like a
// change. What the difference means here is not lost: fromPackage() keeps a path that is already in this PC's
// database as it is when it says the same.
//
// Only the columns the move to ~/.void changes are touched (void/desktop/move-db.cjs), and of those only the ones in a
// package. Messages and tool output are history and stay as written.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fail } from './crypto.mjs'

// The app gets copies beside this file (void/apply-dist.mjs); in the repository both are where they belong.
const require = createRequire(import.meta.url)
const shared = name => {
  const copy = fileURLToPath(new URL(`./${name}.cjs`, import.meta.url))
  return require(fs.existsSync(copy) ? copy : `../../../desktop/${name}.cjs`)
}
const { createMapper, isWindowsPath, samePath } = shared('move-paths')
const { COLUMNS, TRANSCRIPTS } = shared('move-db')

export { samePath }

const V2 = 'orchestration_v2_projection_'
/** The tables of a package whose rows can hold a path. */
export const PATH_TABLES = Object.freeze(['projection_projects',
  ...['threads', 'runs', 'provider_sessions', 'provider_threads', 'checkpoint_scopes', 'subagents', 'turn_items'].map(name => V2 + name)])
/** Folders an agent works in. These always become placeholders; everything else in a row is only shown. */
const WORK = new Set(['projection_projects.workspace_root', `${V2}threads.$.worktreePath`, `${V2}runs.$.workspacePreparation.worktreePath`,
  `${V2}provider_sessions.$.cwd`, `${V2}provider_threads.$.nativeMetadata.cursorStoreCwd`, `${V2}checkpoint_scopes.$.cwd`])
/** Paths the move leaves alone: it looks for them again by itself, another PC could not. */
const MORE = [
  [`${V2}checkpoint_scopes`, 'payload_json', { keys: ['$.repositoryPath'], when: ['"repositoryPath"'] }],
  [`${V2}provider_threads`, 'payload_json', { keys: ['$.nativeMetadata.cursorStoreCwd'], when: ['"cursorStoreCwd"'] }],
]
const ENTRIES = Map.groupBy([...COLUMNS, ...TRANSCRIPTS, ...MORE].filter(([table]) => PATH_TABLES.includes(table)), ([table]) => table)

const TOKEN = '<void-cloud-sync>'
const PLACE = /^<void-cloud-sync>\/([^/]*)(?:\/(.*))?$/s
const PLACE_IN_TEXT = /<void-cloud-sync>([\\/]+)(folder|claude|attachments)(?![\w-])/g

// ---- names that come from the cloud ----

const RESERVED = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i
/** Linux allows 255 bytes ("ü" is two), and ".void-backup-1000" has to fit behind the name. */
const MAX_NAME = 255 - '.void-backup-1000'.length
/** One part of a path that means the same on every PC: nothing Windows reads in another way or refuses. */
export const isSafeName = name => typeof name === 'string' && name !== '' && Buffer.byteLength(name) <= MAX_NAME && name.isWellFormed() &&
  // eslint-disable-next-line no-control-regex -- control characters are exactly what must not be in a name
  !/[<>:"/\\|?*\u0000-\u001f\u007f]/.test(name) && !/[. ]$/.test(name) && !RESERVED.test(name)
/** A path below a folder, with "/": no "..", no drive, no device, no second meaning. */
export const isSafePath = value => typeof value === 'string' && value.length <= 4096 && value.split('/').every(isSafeName)

/** The full path of a file from the cloud, below `root`. Throws `unsafe_path` for a name that could lead elsewhere. */
export function below(root, name) {
  if (!isSafePath(name)) fail('unsafe_path', 'a package names a file in a way it must not')
  return path.join(root, ...name.split('/'))
}

// ---- rows ----

const read = (object, steps) => steps.reduce((value, step) => value?.[step], object)
const write = (object, steps, value) => { steps.slice(0, -1).reduce((at, step) => at[step], object)[steps.at(-1)] = value }
const parse = text => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Calls each(name, kind, value, other) for every path in a row; what it returns is put in its place. */
function eachPath(table, row, other, each) {
  let next = row
  for (const [, column, kind] of ENTRIES.get(table) ?? []) {
    const text = next[column]
    if (typeof text !== 'string') continue
    if (typeof kind === 'string') {
      const value = each(`${table}.${column}`, kind, text, other?.[column])
      if (value !== text) next = { ...next, [column]: value }
      continue
    }
    // Looking for a word first: most rows of the largest table hold no path at all.
    if (kind.when && !kind.when.some(word => text.includes(word))) continue
    const payload = parse(text)
    const known = typeof other?.[column] === 'string' ? parse(other[column]) : undefined
    let changed = false
    for (const key of kind.keys) {
      const steps = key.slice(2).split('.')
      const before = read(payload, steps)
      if (typeof before !== 'string') continue
      const value = each(`${table}.${key}`, 'path', before, read(known, steps))
      if (value === before) continue
      write(payload, steps, value)
      changed = true
    }
    if (changed) next = { ...next, [column]: JSON.stringify(payload) }
  }
  return next
}

/** Every folder an agent worked in, according to this row. Together they are `former` below. */
export function workFolders(table, row) {
  const found = new Set()
  eachPath(table, row, null, (name, _, value) => {
    if (WORK.has(name)) found.add(value)
    return value
  })
  return [...found]
}

const isRoot = folder => path.win32.parse(folder).root === folder || path.posix.parse(folder).root === folder

/**
 * The folders of one thread on this PC.
 * @param {object} folders
 * @param {string} folder         where the thread works from now on
 * @param {string[]} [former]     where it worked besides that: the project of a worktree and workFolders() of all rows
 * @param {(string|null)[]} [claude]  Claude's folders for these; the first one belongs to `folder` (projectFolder())
 * @param {string} [attachments]
 */
export function createFolderMap({ folder, former = [], claude = [], attachments }) {
  const windows = isWindowsPath(folder) || /^\\\\/.test(folder)
  const native = windows ? path.win32 : path.posix
  if (!native.isAbsolute(folder)) fail('invalid', 'a thread needs a full folder')
  const places = { folder, claude: claude[0], attachments }
  const rules = [
    // A thread that works in C:\ keeps its place (WORK), but not everything on the drive belongs to it.
    ...[folder, ...former].filter(from => native.isAbsolute(from) && !isRoot(from)).map(from => ({ from: native.normalize(from), to: `${TOKEN}/folder` })),
    ...claude.filter(Boolean).map(from => ({ from, to: `${TOKEN}/claude` })),
    ...(attachments ? [{ from: attachments, to: `${TOKEN}/attachments` }] : []),
  ]
  const mapper = createMapper(rules)

  const portablePath = (value, work) => {
    // `\\?\C:\…` and `/C:/…` are the same place written differently, and so are "/" and "\" on Windows.
    const plain = native.normalize(windows ? value.replace(/^(?:\\\\\?\\|\/)(?=[A-Za-z]:[\\/])/, '') : value)
    const next = mapper.path(plain)
    const packed = next === plain ? value : (windows ? next.replaceAll('\\', '/') : next).replace(/\/+$/, '')
    // An agent works in the folder of its thread, never in one of the other places.
    return work && PLACE.exec(packed)?.[1] !== 'folder' ? `${TOKEN}/folder` : packed
  }
  const portable = (name, kind, value) =>
    kind === 'path' ? portablePath(value, WORK.has(name)) : kind === 'text' ? mapper.text(value) : inJson(value, mapper.text)

  const localPath = (value, work) => {
    const [, place, rest] = PLACE.exec(value) ?? []
    if (place === undefined) return work ? fail('unsafe_path', 'a package names a folder of another PC') : value
    if (!Object.hasOwn(places, place)) fail('too_new', `a package names a place this Void Code does not know: ${place.slice(0, 40)}`)
    if (work && place !== 'folder') fail('unsafe_path', 'a package lets an agent work outside the folder of its thread')
    // A device name or a colon may well be in the name of a file on Linux, and is only shown. ".." leads out.
    if (rest?.split(/[\\/]/).includes('..')) fail('unsafe_path', 'a package names a path that leads out of its folder')
    // Not known here: it stays a placeholder and goes back as the same one.
    if (!places[place]) return value
    return rest === undefined ? places[place] : native.join(places[place], rest)
  }
  const localText = value => value.replace(PLACE_IN_TEXT, (matched, separator, place) =>
    // The way the separator is written stays: a command for a shell may need "/", also on Windows.
    !places[place] ? matched : windows ? places[place].replace(/[\\/]/g, () => separator) : places[place])
  const local = (name, kind, value) =>
    kind === 'path' ? localPath(value, WORK.has(name)) : kind === 'text' ? localText(value) : inJson(value, localText)

  return Object.freeze({
    /** A row as it goes into a package. The same row object when it holds no path of ours. */
    toPackage: (table, row) => eachPath(table, row, null, portable),
    /**
     * A row from a package for this PC.
     * @param {object} [known]  the same row as this PC has it now, if it has it: where a thread worked and what a
     *   checkpoint restores is more than a package says, so a path that means the same stays as it is here
     */
    fromPackage: (table, row, known) => eachPath(table, row, known, (name, kind, value, own) =>
      typeof own === 'string' && portable(name, kind, own) === value ? own : local(name, kind, value)),
  })
}

/** change() on every string of a JSON text; the same text when nothing changed. */
function inJson(text, change) {
  const deep = value => typeof value === 'string' ? change(value)
    : Array.isArray(value) ? value.map(deep)
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, deep(inner)])) : value
  const value = parse(text)
  if (value === undefined) return text
  const next = JSON.stringify(deep(value))
  return next === JSON.stringify(value) ? text : next
}
