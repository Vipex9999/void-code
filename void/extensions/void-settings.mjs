// Void Code's page "About Void Code" (Z6): which version this is and which T3 Code it builds on. The window asks the
// extension host:
//
// GET  /v1/about      { version, upstream }
//
// Void Code sends no product usage data at all; T3 Code's sending is off in its server (an anchor in
// AnalyticsService.ts) and nothing turns it on.
import fs from 'node:fs'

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

export function createVoidSettings({ whatsNewFile }) {
  return {
    /** [status, payload] for a request the extension host passes on, or null when it is not ours. */
    handle(method, parts) {
      if (parts[0] !== 'v1') return null
      if (parts[1] === 'about' && parts.length === 2) {
        if (method !== 'GET') return [405, { ok: false, error: 'method' }]
        return [200, { ok: true, ...buildInfo(whatsNewFile) }]
      }
      return null
    },
  }
}
