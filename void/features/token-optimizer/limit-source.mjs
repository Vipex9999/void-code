// The bar service's GET /quota as a usage limit source in T3 Code's own settings, so the limits only Void Code
// reads (Codex's from its session files) also show on T3 Code's Usage page and in a thread's details.
//
// T3 Code 0.1.15 (read from source):
//   - The entry is usageLimitSources[<id>] = { kind: "http", label?, url, managementKey?, enabled } in
//     <data folder>/userdata/settings.json (packages/contracts/src/settings.ts, apps/server/src/config.ts).
//   - The server watches that file (100 ms debounce) and reloads it; its own saves re-read the file first under a
//     lock (apps/server/src/serverSettings.ts), so an entry written here is picked up and kept. A file it cannot
//     parse stays as it is "for the user to repair", and so it stays here too.
//   - Its saves (packages/shared/src/atomicWrite.ts) keep the replaced file's mode (new files owner-only, 0600),
//     write through a symlinked settings.json to its target, and stop retrying a locked rename on Windows once the
//     file changed under them. writeSettings below does the same.
//   - It reads an http source once at server start, when usageLimitSources changes, and every 5 minutes after that
//     (apps/server/src/usage/UsageLimitSources.ts). A loopback URL counts as local to this computer
//     (packages/shared/src/usageLimits.ts), so the source is never merged with another environment's.
//   - Shown: every account with windows; an empty answer adds "Void Code: No accounts reported." to the Usage
//     page, and an unreachable source "Could not read the HTTP quota source." there and under /usage-limits.
//     That is why this is an option, off until the user turns it on, and why the entry goes away with the switch.
//
// Only the entry with SOURCE_ID that points at a bar service on 127.0.0.1 is ours. Anything else, other entries and
// other settings, stays exactly as it is. A test copy (VOID_PORT_BASE) that would write the real
// ~/.void or ~/.t3 (T3 Code's, or a Void Code's that did not move) writes nothing.
//
// Modes: add (put it in, switched on: the option, the switch or the check's button), repair (only move an entry of
// ours to the current port, at start: an entry the user removed or switched off in T3 Code stays that way) and remove.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_BASE, portBase, servicePort } from '../../extensions/ports.mjs'

export const SOURCE_ID = 'void-code'
export const SOURCE_LABEL = 'Void Code'
const OUR_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}\/quota$/

export const quotaUrl = (env = process.env) => `http://127.0.0.1:${servicePort('bar', env)}/quota`
export const settingsFile = t3Home => path.join(t3Home, 'userdata', 'settings.json')
export const isOurs = config => config?.kind === 'http' && typeof config.url === 'string' && OUR_URL.test(config.url)

const isPlainObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The same file or folder: junctions, symlinks and 8.3 short names resolved where the path exists. */
function samePath(a, b) {
  const norm = p => {
    let resolved = path.resolve(p)
    try {
      resolved = fs.realpathSync.native(resolved)
    } catch {}
    return resolved.replace(/[\\/]+$/, '')
  }
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b)
}

/** The user's home folders: the one the environment names and the one the system account has (a test copy changes the first). */
function homes(home) {
  const list = [home]
  try {
    list.push(os.userInfo().homedir)
  } catch {}
  return list.filter(Boolean)
}

/** Why nothing may be written here, or null. A test copy must never reach the user's real settings. */
export function blocked({ t3Home, env = process.env, home = os.homedir() }) {
  let base
  try {
    base = portBase(env)
  } catch {
    return 'ports'
  }
  if (base !== DEFAULT_BASE && homes(home).some(h => ['.void', '.t3'].some(name => samePath(t3Home, path.join(h, name))))) return 'test-copy'
  return null
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
/** The same quota address: localhost, 127.0.0.1 and [::1] count as one host, a trailing slash makes no difference. */
export function sameQuotaUrl(a, b) {
  const key = raw => {
    try {
      const u = new URL(raw)
      const host = LOOPBACK.has(u.hostname.toLowerCase()) ? 'loopback' : u.hostname.toLowerCase()
      return `${u.protocol}//${host}:${u.port || (u.protocol === 'https:' ? '443' : '80')}${u.pathname.replace(/\/+$/, '')}${u.search}`
    } catch {
      return null
    }
  }
  const ka = typeof a === 'string' ? key(a) : null
  return ka !== null && ka === (typeof b === 'string' ? key(b) : null)
}

const duplicateOf = (sources, url) => Object.entries(sources).some(([id, c]) => id !== SOURCE_ID && c?.kind === 'http' && sameQuotaUrl(c?.url, url))

/**
 * What the settings file says about our entry: present (ours, current URL, on), off (ours, switched off in T3 Code),
 * stale (ours, another URL), absent, taken (the id holds someone else's entry), duplicate (the user added this URL
 * under another id), unreadable (no valid JSON object) or none (T3 Code's data folder is not there).
 */
export function inspect({ t3Home, env = process.env }) {
  const read = readSettings(settingsFile(t3Home))
  if (read.state !== 'ok') return read.state
  let url
  try {
    url = quotaUrl(env)
  } catch {
    return 'none'
  }
  const sources = read.settings.usageLimitSources ?? {}
  const current = sources[SOURCE_ID]
  if (current !== undefined && !isOurs(current)) return 'taken'
  if (duplicateOf(sources, url)) return 'duplicate'
  if (current === undefined) return 'absent'
  if (current.url !== url) return 'stale'
  return current.enabled === false ? 'off' : 'present'
}

/** Identity of the file as read: a save by T3 Code in between changes it. */
function versionOf(file) {
  try {
    const s = fs.statSync(file)
    return { id: `${s.ino}:${s.size}:${s.mtimeMs}`, readOnly: (s.mode & 0o200) === 0, mode: s.mode & 0o777 }
  } catch {
    return { id: 'missing', readOnly: false, mode: null }
  }
}

function readSettings(file) {
  if (!fs.existsSync(path.dirname(file))) return { state: 'none' }
  const version = versionOf(file)
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    return error?.code === 'ENOENT' ? { state: 'ok', settings: {}, missing: true, version } : { state: 'unreadable' }
  }
  try {
    const settings = JSON.parse(raw)
    if (!isPlainObject(settings)) return { state: 'unreadable' }
    if (settings.usageLimitSources !== undefined && !isPlainObject(settings.usageLimitSources)) return { state: 'unreadable' }
    return { state: 'ok', settings, version }
  } catch {
    // T3 Code reads comments and trailing commas too; such a file is the user's own work and stays untouched.
    return { state: 'unreadable' }
  }
}

/**
 * The settings with our entry as the mode says, or null when nothing changes. `previous` is an entry of ours to
 * put back as it was (label and all) when there is none.
 */
export function withSource(settings, mode, url, previous = undefined) {
  if (mode === true) mode = 'add'
  if (mode === false) mode = 'remove'
  const sources = isPlainObject(settings.usageLimitSources) ? settings.usageLimitSources : {}
  const current = sources[SOURCE_ID]
  if (current !== undefined && !isOurs(current)) return null
  // Added by hand under another id already: ours would show the same limits twice.
  const duplicate = duplicateOf(sources, url)
  const put = entry => {
    if (current && JSON.stringify(current) === JSON.stringify(entry)) return null
    return { ...settings, usageLimitSources: { ...sources, [SOURCE_ID]: entry } }
  }
  if (mode === 'add' && !duplicate) {
    const base = current ?? (isOurs(previous) ? previous : {})
    return put({ ...base, kind: 'http', label: typeof base.label === 'string' && base.label ? base.label : SOURCE_LABEL, url, enabled: true })
  }
  if (mode === 'repair' && !duplicate) {
    // Only the port follows Void Code; removed, switched off or renamed in T3 Code stays as the user left it.
    return current === undefined ? null : put({ ...current, url })
  }
  if (current === undefined) return null
  const { [SOURCE_ID]: _ours, ...rest } = sources
  const next = { ...settings, usageLimitSources: rest }
  if (Object.keys(rest).length === 0) delete next.usageLimitSources
  return next
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Where a write lands: the target of a symlinked settings.json, so the link stays (as T3 Code does). */
function writeTarget(file) {
  try {
    return fs.realpathSync(file)
  } catch {}
  try {
    // A link whose target does not exist yet: write the target.
    if (fs.lstatSync(file).isSymbolicLink()) return path.resolve(path.dirname(file), fs.readlinkSync(file))
  } catch {}
  return file
}

const isRenameLock = error => ['EPERM', 'EBUSY', 'EACCES'].includes(error?.code)

/**
 * Puts our entry in, repairs it or takes it out (mode add, repair, remove; want: true/false means add/remove).
 * Returns what happened: written, unchanged, or the reason it left the file alone. Never throws. The file is read
 * again right before each write and replaced in one step; if it changed in between, it is read and changed again.
 */
export async function syncLimitSource({ mode, want, previous, t3Home, env = process.env, home = os.homedir(), attempts = 20, retryMs = 100 }) {
  mode ??= want ? 'add' : 'remove'
  const why = blocked({ t3Home, env, home })
  if (why) return { result: 'skipped', reason: why }
  let url
  try {
    url = quotaUrl(env)
  } catch {
    return { result: 'skipped', reason: 'ports' }
  }
  const file = settingsFile(t3Home)
  let lastError = null
  for (let attempt = 0; attempt < attempts; attempt++) {
    const read = readSettings(file)
    if (read.state !== 'ok') return { result: 'skipped', reason: read.state }
    const next = withSource(read.settings, mode, url, previous)
    if (next === null) return { result: 'unchanged' }
    // A missing file is only made for an entry to add; T3 Code reads no file as its defaults.
    if (read.missing && mode !== 'add') return { result: 'unchanged' }
    const target = writeTarget(file)
    const tmp = path.join(path.dirname(target), `${path.basename(target)}.void-${process.pid}-${attempt}.tmp`)
    // The replaced file's mode, owner-only for a new one: the file can hold keys (managementKey, provider secrets).
    const fileMode = read.version.mode ?? 0o600
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: fileMode, flush: true })
      if (process.platform !== 'win32') fs.chmodSync(tmp, fileMode)
      // T3 Code saved in the meantime: read its version and change that one instead.
      if (versionOf(file).id !== read.version.id) {
        // Not rmSync: in Node 24.13 it silently leaves files whose path has an umlaut.
        fs.unlinkSync(tmp)
        continue
      }
      fs.renameSync(tmp, target)
      return { result: 'written' }
    } catch (error) {
      lastError = error
      try {
        fs.unlinkSync(tmp)
      } catch {}
      // Windows refuses the rename while another process has the file open (T3 Code reading it): try again,
      // about two seconds as T3 Code does. A read-only file refuses for good.
      if (!isRenameLock(error) || read.version.readOnly) break
      await pause(retryMs)
    }
  }
  return { result: 'failed', reason: String(lastError?.message ?? lastError ?? 'the file kept changing') }
}

/**
 * Makes T3 Code read the source again: takes our entry out and, after T3 Code's reload, puts it back as it was.
 * For when T3 Code read it before the bar service listened (it then shows "Could not read the HTTP quota source."
 * until its next read, 5 minutes later). Only an entry of ours that is on and current is touched.
 */
export async function nudgeLimitSource({ t3Home, env = process.env, home = os.homedir(), gapMs = 1500, stillWanted = () => true }) {
  if (inspect({ t3Home, env }) !== 'present') return { result: 'unchanged' }
  const previous = readSettings(settingsFile(t3Home)).settings?.usageLimitSources?.[SOURCE_ID]
  const out = await syncLimitSource({ mode: 'remove', t3Home, env, home })
  if (out.result !== 'written') return out
  await pause(gapMs)
  // Switched off in the meantime: it stays out.
  if (!stillWanted()) return { result: 'written' }
  return syncLimitSource({ mode: 'add', previous, t3Home, env, home })
}
