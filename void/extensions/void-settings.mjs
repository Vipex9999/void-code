// Void Code's own settings, for the page "About Void Code" (Z5, Z6). Kept in ~/.t3/void/settings.json, because the
// desktop app reads them before the server starts (void/desktop/telemetry.cjs); the window changes them through the
// extension host:
//
// GET  /v1/about      { version, upstream, telemetry }
// POST /v1/settings   { telemetry } — takes effect at the next start
//
// T3 Code sends pseudonymous usage data to its statistics service. Void Code turns that off (an anchor in
// AnalyticsService.ts) unless the user switches "Send usage data to T3 Code" on here.
import fs from 'node:fs'
import path from 'node:path'

export const SETTINGS_FILE_NAME = 'settings.json'

/** The stored settings; anything unreadable counts as the defaults. */
export function readVoidSettings(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    return { telemetry: data?.telemetry === true }
  } catch {
    return { telemetry: false }
  }
}

export function writeVoidSettings(file, changes) {
  const next = { ...readVoidSettings(file), ...changes }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`)
  return next
}

/** Version and base of this build, from the "New in Void Code" file the release run stamps. */
export function buildInfo(whatsNewFile) {
  try {
    const data = JSON.parse(fs.readFileSync(whatsNewFile, 'utf8'))
    return {
      version: typeof data?.current === 'string' ? data.current : null,
      upstream: typeof data?.upstream === 'string' ? data.upstream.replace(/^v/, '') : null,
    }
  } catch {
    return { version: null, upstream: null }
  }
}

export function createVoidSettings({ file, whatsNewFile }) {
  return {
    /** [status, payload] for a request the extension host passes on, or null when it is not ours. */
    handle(method, parts, body) {
      if (parts[0] !== 'v1') return null
      if (parts[1] === 'about' && parts.length === 2) {
        if (method !== 'GET') return [405, { ok: false, error: 'method' }]
        return [200, { ok: true, ...buildInfo(whatsNewFile), ...readVoidSettings(file) }]
      }
      if (parts[1] === 'settings' && parts.length === 2) {
        if (method === 'GET') return [200, { ok: true, ...readVoidSettings(file) }]
        if (method !== 'POST') return [405, { ok: false, error: 'method' }]
        if (typeof body?.telemetry !== 'boolean') return [400, { ok: false, error: 'telemetry must be true or false' }]
        return [200, { ok: true, ...writeVoidSettings(file, { telemetry: body.telemetry }) }]
      }
      return null
    },
  }
}
