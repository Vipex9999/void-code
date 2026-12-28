// Cloud Sync: what every way into a cloud has in common. There are two of them, a folder another program keeps in sync
// (remote-folder.mjs) and WebDAV (remote-webdav.mjs), and nothing above them knows which one it has:
//
//   list(folder)          every file below a folder, [{ path, size }], in no order; size is null when the cloud does not
//                         say it. A folder that does not exist has no files; a cloud that is not there is an error.
//                         Files that are not ours are listed too, parseBlobPath() and parseManifestPath() tell
//   read(path, { length })  the bytes, or only the first ones; null when there is no such file (yet)
//   write(path, bytes)    puts a file in its place, with its folders, over one that is there
//   create(path, bytes)   the same only when nothing is there. Says whether the file there is this one; it never
//                         writes over another. Two PCs at the same moment may both hear yes: see placeVault()
//   remove(path)          whether or not it is still there
//   close()               lets go of open connections
//   twins()               only where it can happen, in a folder: names of folders beside ours that are ours as well. Two
//                         PCs that make "Void Code" at the same moment get two of them from Google Drive, which shows the
//                         second as "Void Code (1)". Never an error
//
// Paths are those of blobs.mjs, manifest.mjs and vault.mjs, with "/", below the folder "Void Code" that each of them
// makes itself. An upload that breaks off may leave a part of the file behind (some WebDAV servers keep it, some sync
// clients show it): isWhole() finds out before an upload is skipped, and reading one says "truncated".
//
// They try again on their own for some seconds. After that they throw a CloudSyncError; its code says what to do:
//   offline           no connection, or the folder is not there (drive, network, sync client). Later again
//   busy              the cloud wants a pause; error.retryAfter in ms when it says how long
//   full              no space left
//   denied            name or password are refused. Nothing more is sent: servers lock out who keeps trying
//   forbidden         signed in, but not allowed to write or read there
//   too_large         more than the server takes, or a file larger than ours ever are
//   no_cloud          something answers, but it is not what the user said: no WebDAV, no Nextcloud, no such folder
//   certificate       https without a certificate this PC trusts
//   insecure          http:// to somewhere on the internet: never
//   insecure_local    http:// in the user's own network: only after asking (localHttp)
//   redirected        the server sends us to another address (error.address); a password never goes along
//   expired           the login in the browser was not finished in time
//   unexpected        any other answer
// No message holds a password, a token, an answer of the server or a path on this PC, and there is no `cause`.
import { setTimeout as delay } from 'node:timers/promises'
import { CloudSyncError, fail, LIMITS, SIZE_BYTES, wholeSize } from './crypto.mjs'
import { parseBlobPath } from './blobs.mjs'
import { VAULT_FILE } from './vault.mjs'

/** Who chooses this folder itself, on the second PC for example, means the one it lies in. */
export const ROOT_FOLDER = 'Void Code'
/** What a cloud makes of that name when there are two: "Void Code (1)", "Void Code (Ada's conflicted copy)". */
export const TWIN_FOLDER = /^Void Code ?\((\d+|.*(conflict|konflikt).*)\)$/i

/** @returns {CloudSyncError & { retryAfter?: number, address?: string }} */
export const cloudError = (code, message, more) => Object.assign(new CloudSyncError(code, message), more)

/** A path of ours. Everything else is refused here, before it becomes a file name or an address. */
export function checkedPath(path) {
  if (typeof path === 'string' && path.length <= 200 && path.split('/').every(part => /^[a-z0-9]+(\.[a-z]+)?$/.test(part))) return path
  return fail('invalid', 'not a path of Cloud Sync')
}
export const checkedFolder = folder => folder === '' ? '' : checkedPath(folder)

/** Waits, and ends with the signal's own reason: the caller tells by it that it was stopped, not that something failed. */
export const pausing = signal => ms => delay(ms, undefined, { signal }).catch(error => {
  signal?.throwIfAborted()
  throw error
})

/** Whether to look into a folder. Those someone else has put there are none of our business. */
export const isOurFolder = name => /^[a-z0-9]+$/.test(name)

/** The most that is read of a file, so that no cloud can fill this PC's memory. */
export const mostBytes = path => parseBlobPath(path) ? LIMITS.content.file : LIMITS.manifest.file

/** Whether a listed file is there to its end, by the length it gives itself. Costs a short read: ask before an upload. */
export async function isWhole(remote, { path, size }) {
  const start = await remote.read(path, { length: SIZE_BYTES })
  const whole = start && wholeSize(start)
  return whole !== null && whole === size
}

// What a file can look like while a sync client or another PC is still writing it.
const MAY_PASS = new Set(['altered', 'not_ours', 'swapped', 'other_vault'])

/**
 * Reads and opens something, and once more a little later before it is called changed. `work` has to read again each
 * time. "Not there yet" (truncated) is thrown at once, that is no fault.
 * @template T @param {() => Promise<T>} work @returns {Promise<T>}
 */
export async function twice(work, { pause = 3000, signal, sleep = pausing(signal) } = {}) {
  try {
    return await work()
  } catch (error) {
    if (!(error instanceof CloudSyncError) || !MAY_PASS.has(error.code)) throw error
  }
  await sleep(pause)
  return work()
}

/**
 * Writes vault.json and looks what lies there afterwards, twice with a pause between. Not every server keeps a second
 * PC from writing over it (WebDAV without If-None-Match), and a folder never does. Go on with `file`, whoever wrote it.
 * If another PC still comes later than that, verifyVault() says other_vault at the next look, and nothing is lost.
 * @param {Buffer} file
 * @param {{ replace?: boolean }} [opts]  replace: a new password; otherwise one that is there stays
 * @returns {Promise<{ file: Buffer, ours: boolean }>}
 */
export async function placeVault(remote, file, { replace = false, pause = 3000, signal, sleep = pausing(signal) } = {}) {
  if (replace) await remote.write(VAULT_FILE, file)
  else await remote.create(VAULT_FILE, file)
  let there
  for (const wait of [0, pause]) {
    if (wait) await sleep(wait)
    there = await remote.read(VAULT_FILE)
    if (!there) fail('truncated', 'vault.json was written and has not arrived yet')
    if (!there.equals(file)) return { file: there, ours: false }
  }
  return { file: there, ours: true }
}
