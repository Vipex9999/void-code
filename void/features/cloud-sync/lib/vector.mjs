// Cloud Sync: which of two versions of a thread is newer, without trusting any PC's time.
//
// Every version carries a counter for each PC that changed it, { <id of a PC>: 7, … }, and the fingerprint of its
// content. A PC only ever raises its own counter, and only when the fingerprint changed.
import { fail } from './crypto.mjs'

export const isDeviceId = id => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id)
export const isFingerprint = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
export const isClock = clock => clock !== null && typeof clock === 'object' && !Array.isArray(clock) && Object.keys(clock).length > 0 &&
  Object.entries(clock).every(([id, count]) => isDeviceId(id) && Number.isSafeInteger(count) && count >= 1)

const checked = clock => isClock(clock) ? clock : fail('invalid', 'not a set of counters')
/** One of them has seen something the other has not. */
const hasMore = (a, b) => Object.keys(a).some(id => a[id] > (b[id] ?? 0))

/** Both sets of counters together: what a PC has seen once it knows both. */
export function merge(a, b) {
  const both = { ...checked(a) }
  for (const [id, count] of Object.entries(checked(b))) both[id] = Math.max(both[id] ?? 0, count)
  return both
}

/**
 * The version after a look at this PC's thread: the same one when its content is, otherwise with our counter raised.
 * @param {{ clock: object, fingerprint: string }|null} last  null: never synced
 * @param {string} device
 * @param {string} fingerprint  of the thread as it is now
 */
export function advance(last, device, fingerprint) {
  if (!isDeviceId(device) || !isFingerprint(fingerprint)) fail('invalid', 'a version needs a PC and a fingerprint')
  if (last && last.fingerprint === fingerprint) return last
  const clock = last ? checked(last.clock) : {}
  return { clock: { ...clock, [device]: (clock[device] ?? 0) + 1 }, fingerprint }
}

/**
 * What to do with a thread that is here and in the cloud.
 *   fetch     the cloud has all of ours and more
 *   upload    we have all of the cloud's and more
 *   same      nothing to do; keep merge() of both counters when they differ
 *   conflict  both have something of their own: ours stays, the other one comes as a new thread
 * @param {{ clock: object, fingerprint: string }} own
 * @param {{ clock: object, fingerprint: string }} cloud
 */
export function compare(own, cloud) {
  const ours = hasMore(checked(own.clock), checked(cloud.clock)), theirs = hasMore(cloud.clock, own.clock)
  if (ours !== theirs) return ours ? 'upload' : 'fetch'
  // Both or none went on: the content decides. Equal counters with different contents must not happen (a restored
  // disk that counts again could do it), and then nothing may be lost either.
  return own.fingerprint === cloud.fingerprint ? 'same' : 'conflict'
}

/**
 * Of all versions of one thread, those no other one contains; more than one when PCs went on side by side. PCs that
 * came to the same content on their own count as one version with the counters of all of them.
 * @template {{ clock: object, fingerprint: string }} T
 * @param {T[]} versions
 * @returns {T[]}
 */
export function newest(versions) {
  const byContent = new Map()
  for (const version of versions) {
    const known = byContent.get(version.fingerprint)
    if (!known) byContent.set(version.fingerprint, version)
    else byContent.set(version.fingerprint, { ...(compare(known, version) === 'fetch' ? version : known), clock: merge(known.clock, version.clock) })
  }
  const distinct = [...byContent.values()]
  return distinct.filter(version => !distinct.some(other => compare(version, other) === 'fetch'))
}
