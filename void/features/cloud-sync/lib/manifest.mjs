// Cloud Sync: what a PC has put into the cloud. devices/<id of the PC>/<number>.vcm, sealed like every other file.
//
// Only the PC itself writes into its folder, each time under the next number, and no manifest is ever changed. So no
// file has two writers, and every PC works out the whole from the newest manifest of each. Contents go up first and
// the manifest last: whatever is cut off in between, the newest whole manifest names only what is there.
//
// The plain bytes are JSON:
//   device     { id, name, … }     the PC's name is only in here; the folder has a random id
//   number, writtenAt              as in the path; time in ms, only to show it
//   packages   [{ id, clock, fingerprint, schema, needs, parts, info }]
//                id           the thread
//                clock, fingerprint   its version (vector.mjs)
//                schema       state of the database the rows were read from
//                needs        ids of the threads that have to be there first
//                parts        [{ role, name?, size, blobs }]   role says what it is, blobs its pieces in order
//                info         whatever the page shows: title, project, times
//   projects   [{ id, … }]
// Fields a reader does not know are kept as they are, so a newer version can add some without a new format.
import { CloudSyncError, fail, open, seal } from './crypto.mjs'
import { isBlobName } from './blobs.mjs'
import { isClock, isDeviceId, isFingerprint } from './vector.mjs'

/** A PC keeps this many of its manifests in the cloud. */
export const KEEP_MANIFESTS = 10
/** A content goes once no manifest has named it for this long. */
export const KEEP_UNUSED_MS = 30 * 24 * 60 * 60_000
/** Between two looks this much counts at most, whatever the clock says: one that was wrong once costs no content. */
const MAX_STEP_MS = 24 * 60 * 60_000
const MAX_NUMBER = 9_999_999_999

const isNumber = value => Number.isSafeInteger(value) && value >= 1 && value <= MAX_NUMBER
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = value => typeof value === 'string' && value !== ''

/** Ten digits, so that every file list shows them in their order. */
export function manifestPath(device, number) {
  if (!isDeviceId(device) || !isNumber(number)) fail('invalid', 'a manifest needs a PC and a number')
  return `devices/${device}/${String(number).padStart(10, '0')}.vcm`
}

/** The PC and number of a path, or null for everything that is not ours (temporary and conflicted copies). */
export function parseManifestPath(path) {
  const [, device, digits] = /^devices\/([0-9a-f]{32})\/(\d{10})\.vcm$/.exec(path) ?? []
  return device && isNumber(Number(digits)) ? { device, number: Number(digits) } : null
}

/** What is wrong with a manifest, or null. */
function problem(manifest) {
  if (!isObject(manifest) || !isObject(manifest.device) || !isDeviceId(manifest.device.id) || !isText(manifest.device.name)) return 'device'
  if (!isNumber(manifest.number)) return 'number'
  if (!Number.isSafeInteger(manifest.writtenAt) || manifest.writtenAt < 0) return 'writtenAt'
  if (!Array.isArray(manifest.projects) || !manifest.projects.every(p => isObject(p) && isText(p.id))) return 'projects'
  if (!Array.isArray(manifest.packages)) return 'packages'
  const seen = new Set()
  for (const pack of manifest.packages) {
    if (!isObject(pack) || !isText(pack.id) || seen.has(pack.id)) return 'packages: id'
    seen.add(pack.id)
    if (!isClock(pack.clock) || !isFingerprint(pack.fingerprint)) return `${pack.id}: version`
    if (!Number.isSafeInteger(pack.schema) || pack.schema < 1) return `${pack.id}: schema`
    if (!Array.isArray(pack.needs) || !pack.needs.every(id => isText(id) && id !== pack.id)) return `${pack.id}: needs`
    if (!isObject(pack.info)) return `${pack.id}: info`
    if (!Array.isArray(pack.parts) || !pack.parts.every(part => isObject(part) && isText(part.role) && Number.isSafeInteger(part.size) && part.size >= 0 &&
      (part.name === undefined || isText(part.name)) && Array.isArray(part.blobs) && part.blobs.every(isBlobName) && (part.size > 0) === (part.blobs.length > 0))) return `${pack.id}: parts`
  }
  return null
}

/** @returns {Promise<{ path: string, file: Buffer }>} */
export async function sealManifest(manifest, keys) {
  const wrong = problem(manifest)
  if (wrong) fail('invalid', `this manifest must not be written: ${wrong}`)
  const path = manifestPath(manifest.device.id, manifest.number)
  return { path, file: await seal(Buffer.from(JSON.stringify(manifest), 'utf8'), { kind: 'manifest', path, keys }) }
}

/** @param {Buffer} file @param {{ device: string, number: number }} place */
export async function openManifest(file, { device, number }, keys) {
  const path = manifestPath(device, number)
  const plain = await open(file, { kind: 'manifest', path, keys })
  let manifest
  try {
    manifest = JSON.parse(plain.toString('utf8'))
  } catch {
    // Without the reason: JSON.parse quotes the text it stumbled over, and that is someone's thread, not for a log.
    fail('altered', `${path} holds no manifest`)
  }
  const wrong = problem(manifest) ?? (manifest.device.id === device && manifest.number === number ? null : 'another place')
  if (wrong) fail('altered', `${path} holds no sound manifest: ${wrong}`)
  return manifest
}

/**
 * The newest whole manifest of a PC. One that has not arrived whole is passed over for the one before it, and `waiting`
 * says so: "waiting for the cloud", not an error. Any other problem is thrown: an older manifest in the place of a
 * changed one would hide the change.
 * @param {object} from
 * @param {string} from.device
 * @param {number[]} from.numbers        what the cloud lists for this PC
 * @param {number} [from.lastSeen]       the highest number this PC has read from it so far
 * @param {(path: string) => Promise<Buffer|null>} from.load  null: listed, but not there (yet)
 * @returns {Promise<{ manifest: object|null, waiting: boolean }>} manifest is null when there is nothing newer to
 *   show than what this PC knows, because it has not arrived
 */
export async function newestManifest({ device, numbers, lastSeen = 0, load }, keys) {
  const sorted = [...new Set(numbers)].sort((a, b) => b - a)
  if ((sorted[0] ?? 0) < lastSeen) fail('rolled_back', `the cloud lists manifest ${sorted[0] ?? 0} of ${device}, this PC has already seen ${lastSeen}`)
  let waiting = false
  for (const number of sorted) {
    if (number < lastSeen) break
    const file = await load(manifestPath(device, number))
    try {
      if (file) return { manifest: await openManifest(file, { device, number }, keys), waiting }
    } catch (error) {
      if (!(error instanceof CloudSyncError) || error.code !== 'truncated') throw error
    }
    waiting = true
  }
  return { manifest: null, waiting }
}

/**
 * The number for this PC's next manifest. Store it before writing the file: a number that was never written does no
 * harm, one that is used twice does. Finds the cloud a higher one than this PC has stored, then a copy of this disk
 * writes too, or the disk was set back to an older state, and its counters (vector.mjs) can no longer be trusted
 * either: go on under a new id. Two copies of a disk that write the same number at the same moment do not show here;
 * a PC finds that out by looking whether its last manifest in the cloud is still the one it wrote.
 * @param {number[]} numbers  what the cloud lists for this PC
 * @param {number} last       the last number this PC has stored, 0 at the beginning
 */
export function nextNumber(numbers, last) {
  const highest = Math.max(0, ...numbers)
  if (highest > last) fail('device_reused', `manifest ${highest} of this PC is in the cloud, but it only knows ${last} itself`)
  return last + 1
}

/** The manifests of a PC that may go: all but its newest ten. */
export const outdatedManifests = numbers => [...new Set(numbers)].sort((a, b) => b - a).slice(KEEP_MANIFESTS)

/** The names of all contents a manifest needs. */
export const namedBlobs = manifest => new Set(manifest.packages.flatMap(pack => pack.parts.flatMap(part => part.blobs)))

/**
 * Which contents may go. A PC that was off for long still counts: hand over every kept manifest of every PC.
 * @param {object} state
 * @param {string[]} state.blobs         names of all contents in the cloud
 * @param {object[]} state.manifests     every kept manifest
 * @param {boolean} state.complete       false: one could not be read or has not arrived. Then nothing goes, it may name anything
 * @param {{ at?: number, for?: Record<string, number> }} state.unused  the answer of the last time, {} at the beginning:
 *   when that was, and for how many ms each content has been without a manifest
 * @param {number} state.now
 * @returns {{ remove: string[], unused: { at: number, for: Record<string, number> } }}
 */
export function sweep({ blobs, manifests, complete, unused, now }) {
  if (!complete) return { remove: [], unused }
  // The time that passed is added up, never taken from two dates far apart: a clock that is a year ahead, or back in
  // 1970 for one start, would otherwise let everything go at once, also what is just being uploaded.
  const passed = Math.min(Math.max(now - (unused.at ?? now), 0), MAX_STEP_MS)
  const named = new Set(manifests.flatMap(manifest => [...namedBlobs(manifest)]))
  const next = {}
  const remove = []
  for (const name of blobs) {
    if (named.has(name)) continue
    const before = unused.for?.[name]
    next[name] = before === undefined ? 0 : before + passed
    if (next[name] >= KEEP_UNUSED_MS) remove.push(name)
  }
  return { remove, unused: { at: now, for: next } }
}
