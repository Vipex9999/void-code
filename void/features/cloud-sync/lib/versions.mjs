// Cloud Sync: which version of a thread goes on, worked out by every PC on its own and by all of them the same way.
//
// A version is { clock, fingerprint, info }. vector.mjs says which of two has seen more. A package says a little more in
// its `info`, so that a PC that was away, was set up anew or was cut off does not take for a conflict what is none:
//   past     fingerprints this thread had before, the newest first: who still has one of these has nothing of its own
//   copied   fingerprints that lost a conflict: what they hold is in a thread of its own, whose ids come from them
//   copyOf   set in such a copy: the fingerprint it was made of
//   by       { id, name } of the PC that wrote the version
//   stamps   when title, pin and the like were last changed. They are no content: for each the later change counts
import { compare, merge } from './vector.mjs'

const PAST = 60
/** Enough to tell fingerprints apart, and a manifest names hundreds of threads. */
export const short = fingerprint => fingerprint.slice(0, 16)
const has = (list, fingerprint) => list?.includes(short(fingerprint)) ?? false
/** `list` with one more in front. */
export const remember = (list, ...fingerprints) => [...new Set([...fingerprints.map(short), ...(list ?? [])])].slice(0, PAST)

/**
 * The clock of a conflict copy comes only from what it was made of: every PC makes the same copy, so it is one version.
 * With the clock of its original, or that of the PC that made it, a message in it could count as one that is known.
 */
export const copyClock = fingerprint => ({ [fingerprint.slice(0, 32)]: 1 })

const sameClock = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(id => a[id] === b[id])

/** As compare() of vector.mjs: 'same', 'fetch' (`other` holds all of `own`), 'upload' (the reverse) or 'conflict'. */
export function relate(own, other) {
  if (own.fingerprint === other.fingerprint) return 'same'
  // Two copies of one version can name different sources, each the one its PC has.
  if (own.info.copyOf && own.info.copyOf === other.info.copyOf && sameClock(own.clock, other.clock)) return 'same'
  for (const list of ['copied', 'past']) {
    const ours = has(own.info[list], other.fingerprint), theirs = has(other.info[list], own.fingerprint)
    if (ours !== theirs) return ours ? 'upload' : 'fetch'
  }
  return compare(own, other)
}

/** What of this version stands in a copy already, according to the other one. */
export const isCopied = (version, other) => has(other.info.copied, version.fingerprint)

/**
 * Of all versions of a thread those no other one holds; the one that keeps the thread comes first. Every PC has to
 * choose the same one, whichever versions it has already seen: the version with more from the PC whose id comes first.
 * @template {{ clock: object, fingerprint: string, info: object }} T @param {T[]} versions @returns {T[]}
 */
export function leading(versions) {
  const distinct = []
  for (const version of versions) {
    const at = distinct.findIndex(known => relate(known, version) === 'same')
    if (at < 0) distinct.push(version)
    else distinct[at] = { ...distinct[at], clock: merge(distinct[at].clock, version.clock) }
  }
  const left = distinct.filter(version => !distinct.some(other => other !== version && relate(version, other) === 'fetch'))
  // Three in a circle must not be possible. If they were, all of them count, and nothing is lost.
  return (left.length ? left : distinct).sort(order)
}
function order(a, b) {
  for (const id of [...new Set([...Object.keys(a.clock), ...Object.keys(b.clock)])].sort()) {
    const more = (b.clock[id] ?? 0) - (a.clock[id] ?? 0)
    if (more !== 0) return more
  }
  return a.fingerprint < b.fingerprint ? -1 : 1
}

// ---- title, pin and the like ----

/** What only makes sense together. */
const HEADS = Object.freeze({
  title: ['title', 'titleRenamed'],
  archive: ['archivedAt'],
  pin: ['pinnedAt'],
  settle: ['settledOverride', 'settledAt', 'unsettledAt'],
  snooze: ['snoozedUntil', 'snoozedAt'],
  tags: ['tags'],
  group: ['group'],
})
const text = value => JSON.stringify(value ?? null)
const sameHead = (fields, a, b) => fields.every(field => text(a[field]) === text(b[field]))

/** The stamps after a look at the thread: one that changed since gets a new one, later than any this PC knows of. */
export function stampHeads(before, now, time) {
  const stamps = { ...before?.stamps }
  if (before) for (const [name, fields] of Object.entries(HEADS)) if (!sameHead(fields, before, now)) stamps[name] = Math.max(time, (stamps[name] ?? 0) + 1)
  return stamps
}

/** Both together. `fields`: what this PC should show; `changed`: that is not what it shows now. */
export function mergeHeads(own, theirs) {
  const fields = {}, stamps = { ...own.stamps }
  let changed = false
  for (const [name, list] of Object.entries(HEADS)) {
    const [ours, other] = [own.stamps?.[name] ?? 0, theirs.stamps?.[name] ?? 0]
    // The same moment on both, which is mostly never at all: any rule will do that is the same everywhere.
    const take = !sameHead(list, own, theirs) && (other > ours || (other === ours && text(list.map(f => theirs[f])) > text(list.map(f => own[f]))))
    for (const field of list) fields[field] = (take ? theirs : own)[field] ?? null
    if (take || other > ours) stamps[name] = Math.max(ours, other)
    changed ||= take
  }
  return { fields, stamps, changed }
}
