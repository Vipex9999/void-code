// The bar service's GET /quota as a usage limit source in T3 Code's own settings, so the limits only Void Code
// reads (Codex's from its session files) also show on T3 Code's Usage page and in a thread's details.
//
// T3 Code 0.1.15 (read from source):
//   - The entry is usageLimitSources[<id>] = { kind: "http", label?, url, managementKey?, enabled } in
//     <T3CODE_HOME>/userdata/settings.json (packages/contracts/src/settings.ts, apps/server/src/config.ts).
//   - The server watches that file (100 ms debounce) and reloads it; its own saves re-read the file first under a
//     lock (apps/server/src/serverSettings.ts), so an entry written here is picked up and kept. A file it cannot
//     parse stays as it is "for the user to repair", and so it stays here too.
//   - It reads an http source when the entry changes and every 5 minutes after that
//     (apps/server/src/usage/UsageLimitSources.ts). A loopback URL counts as local to this computer
//     (packages/shared/src/usageLimits.ts), so the source is never merged with another environment's.
//   - Shown: every account with windows; an empty answer adds "Void Code: No accounts reported." to the Usage
//     page, and an unreachable source "Could not read the HTTP quota source." there and under /usage-limits.
//     That is why this is an option, off until the user turns it on, and why the entry goes away with the switch.
//
// Only the entry with SOURCE_ID that points at a bar service on 127.0.0.1 is ours. Anything else, other entries and
// other settings, stays exactly as it is. A test copy (VOID_PORT_BASE) that would write the real ~/.t3 writes nothing.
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
const samePath = (a, b) => {
  const norm = p => path.resolve(p).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b)
}

/** Why nothing may be written here, or null. A test copy must never reach the user's real settings. */
export function blocked({ t3Home, env = process.env, home = os.homedir() }) {
  let base
  try {
    base = portBase(env)
  } catch {
    return 'ports'
  }
  if (base !== DEFAULT_BASE && samePath(t3Home, path.join(home, '.t3'))) return 'test-copy'
  return null
}

/**
 * What the settings file says about our entry: present (ours, as wanted), stale (ours, other URL or switched off),
 * absent, taken (the id holds someone else's entry), duplicate (the user added this URL under another id),
 * unreadable (no valid JSON object) or none (T3 Code's data folder is not there).
 */
export function inspect({ t3Home, env = process.env }) {
  const file = settingsFile(t3Home)
  const read = readSettings(file)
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
  if (Object.entries(sources).some(([id, c]) => id !== SOURCE_ID && c?.kind === 'http' && c?.url === url)) return 'duplicate'
  if (current === undefined) return 'absent'
  return current.url === url && current.enabled !== false && current.label === SOURCE_LABEL ? 'present' : 'stale'
}

function readSettings(file) {
  if (!fs.existsSync(path.dirname(file))) return { state: 'none' }
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    return error?.code === 'ENOENT' ? { state: 'ok', settings: {}, missing: true } : { state: 'unreadable' }
  }
  try {
    const settings = JSON.parse(raw)
    if (!isPlainObject(settings)) return { state: 'unreadable' }
    if (settings.usageLimitSources !== undefined && !isPlainObject(settings.usageLimitSources)) return { state: 'unreadable' }
    return { state: 'ok', settings }
  } catch {
    // T3 Code reads comments and trailing commas too; such a file is the user's own work and stays untouched.
    return { state: 'unreadable' }
  }
}

/** The settings with our entry as wanted, or null when nothing changes. */
export function withSource(settings, want, url) {
  const sources = isPlainObject(settings.usageLimitSources) ? settings.usageLimitSources : {}
  const current = sources[SOURCE_ID]
  if (current !== undefined && !isOurs(current)) return null
  // Added by hand under another id already: ours would show the same limits twice.
  const duplicate = Object.entries(sources).some(([id, c]) => id !== SOURCE_ID && c?.kind === 'http' && c?.url === url)
  if (want && !duplicate) {
    const next = { ...current, kind: 'http', label: SOURCE_LABEL, url, enabled: true }
    if (current && JSON.stringify(current) === JSON.stringify(next)) return null
    return { ...settings, usageLimitSources: { ...sources, [SOURCE_ID]: next } }
  }
  if (current === undefined) return null
  const { [SOURCE_ID]: _ours, ...rest } = sources
  const next = { ...settings, usageLimitSources: rest }
  if (Object.keys(rest).length === 0) delete next.usageLimitSources
  return next
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Puts our entry in (want) or takes it out (!want). Returns what happened: written, unchanged, or the reason it left
 * the file alone. Never throws. The file is read again right before each write and replaced in one step.
 */
export async function syncLimitSource({ want, t3Home, env = process.env, home = os.homedir(), attempts = 5, retryMs = 100 }) {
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
    const next = withSource(read.settings, want, url)
    if (next === null) return { result: 'unchanged' }
    // A missing file is only made for an entry to add; T3 Code reads no file as its defaults.
    if (read.missing && !want) return { result: 'unchanged' }
    const tmp = `${file}.void-${process.pid}-${attempt}.tmp`
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`)
      fs.renameSync(tmp, file)
      return { result: 'written' }
    } catch (error) {
      lastError = error
      try {
        fs.rmSync(tmp, { force: true })
      } catch {}
      // Windows refuses the rename while another process has the file open (T3 Code reading it): try again.
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error?.code)) break
      await pause(retryMs)
    }
  }
  return { result: 'failed', reason: String(lastError?.message ?? lastError) }
}
