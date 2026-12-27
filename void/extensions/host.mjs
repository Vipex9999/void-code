// Void Code's extension host. Runs inside Void Code's own server, starts every extension and answers the
// Settings → Extensions page over a small local web service (127.0.0.1 only).
//
// An extension is a folder under void/features with
//   feature.json   name, description, author, licence, homepage (texts as { en, de })
//   extension.mjs  default export:
//     start(ctx)                once at start, whatever the switch says (cheap: e.g. a local service that answers "off")
//     defaultEnabled(ctx)       the switch for someone who never touched it
//     checks(ctx)               what is in place: [{ id, icon, title, description, required, state, detail, tech, action }]
//                               state: ok | missing | warning | error | skipped; action: id of a step that fixes it
//     actions: { [id]: { label, title, description, kind, placement, confirm, available(view), run(ctx, op) } }
//                               placement "check": offered next to the check it fixes; "row": its own settings row
//     onEnabledChange(ctx, on)  optional
//     options: [{ id, label, description, default }]   on/off settings shown with the extension (texts { en, de })
//     onOptionChange(ctx, id, value)                    optional
// ctx: id, folder, paths, enabled(), option(id), text, run, findPython, findClaude, addToPath, readJson, writeJson,
//      copyFolder, compareVersions, marketplace { name, root(), put(entry), ensureInClaude(claude, onLine) },
//      claudeJson(claude, args, onLine), claudePlugin(claude, id)
// The host adds the `setup` step: run the fixing step of every check that is not in place, in order.
// One failing extension never stops the app or the other extensions.
//
// GET  /v1/extensions                      every extension, as the page shows it
// POST /v1/extensions/:id/check            check again
// POST /v1/extensions/:id/enabled          { enabled } — on only when every required check is in place
// POST /v1/extensions/:id/options          { id, value } — one of the extension's on/off settings
// POST /v1/extensions/:id/actions/:action  start a step; the page follows it through GET
// GET  /v1/whats-new                       what this version brings that the user has not seen (whats-new.mjs);
//                                          an extension's switch only where the extension is new to the user
// POST /v1/whats-new/seen                  the window was closed
// GET  /v1/whats-new/current               the current version's points again (page About Void Code)
// GET  /v1/about, GET/POST /v1/settings     Void Code's own settings and version (void-settings.mjs)
// GET/POST /v1/skills…                      Skills & Plugins (skills/index.mjs); only for Void Code's own window
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as runtime from './runtime.mjs'
import { servicePort } from './ports.mjs'
import { createWhatsNew } from './whats-new.mjs'
import { createVoidSettings } from './void-settings.mjs'
import { createSkills } from './skills/index.mjs'

export const PORT = servicePort('extensions')
const STATE_FILE = path.join(runtime.paths.void, 'extensions.json')
const CHECKS_FRESH_MS = 60_000
// The first checks run a little after start, so Settings → Extensions opens at once without slowing the start.
const WARM_UP_MS = 15_000
const LOG_LINES = 200
const MAX_BODY = 64 * 1024
// A skill's whole text comes in one request.
const MAX_SKILL_BODY = 1024 * 1024

// Since T3 Code 0.1.12 its window strips its own Origin header (t3code://app) from http requests, loopback
// included, and still checks CORS against it. Browsers always send Origin on cross-origin requests, so a
// request without one is the window or a local program; other web pages get a 403.
const WINDOW_ORIGIN = 't3code://app'
// A web page that points its own name at 127.0.0.1 (DNS rebinding) reaches this port as same-origin and sends no
// Origin; its Host header still carries that name. Local programs and Void Code's window use 127.0.0.1 or localhost.
export const loopbackHost = host => !host || /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host)

export function allowedOrigin(origin) {
  if (!origin) return null
  if (/^t3code(-dev)?:\/\//.test(origin)) return origin
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return origin
  return null
}

/**
 * Whether an Origin is Void Code's own window. Stricter than allowedOrigin: what /v1/skills writes, every agent reads as
 * its instructions, so "any page on http://localhost:<port>" (a dev server an agent started) must not get there. Only
 * a dev build's own window (VITE_DEV_SERVER_URL) is such a page.
 */
export function windowOrigin(origin, env = process.env) {
  if (!origin || /^t3code(-dev)?:\/\/[a-z0-9.-]*$/i.test(origin)) return true
  try {
    return Boolean(env.VITE_DEV_SERVER_URL) && new URL(env.VITE_DEV_SERVER_URL).origin === origin && allowedOrigin(origin) !== null
  } catch {
    return false
  }
}

const partsOf = url => (url ?? '/').split('?')[0].split('/').filter(Boolean)

export function createHost({ featuresDir, features, stateFile = STATE_FILE, whatsNew = null, voidSettings = null, skills = null, checksFreshMs = CHECKS_FRESH_MS }) {
  const state = runtime.readJson(stateFile, { version: 1, extensions: {} })
  state.extensions ??= {}
  const saveState = () => runtime.writeJson(stateFile, state)
  const entries = new Map()
  let loading = null
  // The user did something with the extension (switched it on, set it up, ran a step, changed an option). The switch
  // alone cannot tell: everyone gets a stored switch value on first start, and one switched off again looks the same.
  const markUsed = id => {
    if (state.extensions[id]?.used === true) return
    state.extensions[id] = { ...state.extensions[id], used: true }
    saveState()
  }

  const contextFor = (id, folder) => ({
    id,
    folder,
    paths: { ...runtime.paths, data: path.join(runtime.paths.void, id) },
    enabled: () => state.extensions[id]?.enabled === true,
    option: optionId => optionValue(id, optionId),
    text: runtime.text,
    run: runtime.run,
    findPython: runtime.findPython,
    findClaude: runtime.findClaude,
    addToPath: runtime.addToPath,
    readJson: runtime.readJson,
    writeJson: runtime.writeJson,
    copyFolder: runtime.copyFolder,
    compareVersions: runtime.compareVersions,
    marketplace: {
      name: runtime.MARKETPLACE,
      root: runtime.marketplaceRoot,
      put: runtime.putMarketplacePlugin,
      ensureInClaude: runtime.ensureClaudeMarketplace,
    },
    claudeJson: runtime.claudeJson,
    claudePlugin: runtime.claudePlugin,
  })

  function load() {
    loading ??= loadAll()
    return loading
  }

  async function loadAll() {
    for (const meta of features) {
      if (!meta.extension) continue
      const folder = path.join(featuresDir, meta.id)
      const entry = { meta, folder, ctx: contextFor(meta.id, folder), mod: null, checks: null, checkedAt: 0, checking: null, operation: null, loadError: null }
      entries.set(meta.id, entry)
      try {
        entry.mod = (await import(pathToFileURL(path.join(folder, meta.extension)).href)).default
        if (state.extensions[meta.id]?.enabled === undefined) {
          // addedAt: first met by a host that remembers use (see isNewToUser).
          state.extensions[meta.id] = { enabled: Boolean(await entry.mod.defaultEnabled?.(entry.ctx)), addedAt: new Date().toISOString() }
          saveState()
        }
        await entry.mod.start?.(entry.ctx)
      } catch (error) {
        entry.loadError = String(error?.message ?? error)
        console.error(`[void] extension ${meta.id}:`, error)
      }
    }
  }

  // A forced check always starts after anything that ran before it, so it sees what a step just changed;
  // a page asking in the meantime waits for that answer instead of getting the one from before.
  async function refreshChecks(entry, force = false) {
    if (!entry.mod) return []
    if (!force) {
      if (entry.checking) return entry.checking
      if (entry.checks && Date.now() - entry.checkedAt < checksFreshMs) return entry.checks
    }
    const run = (entry.checking ?? Promise.resolve()).catch(() => {}).then(async () => {
      try {
        entry.checks = await entry.mod.checks(entry.ctx)
      } catch (error) {
        entry.checks = [{ id: 'host', icon: 'alert', title: runtime.text('Check failed', 'Prüfung fehlgeschlagen'), required: true, state: 'error', detail: String(error?.message ?? error) }]
      }
      entry.checkedAt = Date.now()
      return entry.checks
    })
    entry.checking = run
    run.finally(() => {
      if (entry.checking === run) entry.checking = null
    })
    return run
  }

  // What the page gets: the checks known now. Older ones are renewed in the background (view.checking), and the page
  // picks up the new ones with its next poll. Only an extension never checked since start waits for its first checks.
  async function knownChecks(entry) {
    if (entry.checks === null) return refreshChecks(entry)
    void refreshChecks(entry)
    return entry.checks
  }

  const isReady = checks => checks.every(c => !c.required || c.state === 'ok' || c.state === 'skipped')

  const optionsOf = id => (Array.isArray(entries.get(id)?.mod?.options) ? entries.get(id).mod.options : [])
  function optionValue(id, optionId) {
    const stored = state.extensions[id]?.options?.[optionId]
    if (typeof stored === 'boolean') return stored
    return optionsOf(id).find(o => o.id === optionId)?.default === true
  }
  async function setOption(entry, optionId, value) {
    if (!optionsOf(entry.meta.id).some(o => o.id === optionId)) return { error: 'unknown-option' }
    const current = state.extensions[entry.meta.id] ?? {}
    state.extensions[entry.meta.id] = { ...current, used: true, options: { ...current.options, [optionId]: value } }
    saveState()
    try {
      await entry.mod?.onOptionChange?.(entry.ctx, optionId, value)
    } catch (error) {
      console.error(`[void] extension ${entry.meta.id}:`, error)
    }
    return { ok: true }
  }

  function view(entry) {
    const { meta } = entry
    const checks = entry.checks ?? []
    const enabled = state.extensions[meta.id]?.enabled === true
    const ready = entry.mod !== null && entry.checks !== null && isReady(checks)
    const base = {
      id: meta.id,
      name: meta.name,
      description: meta.description,
      author: meta.author ?? null,
      license: meta.license ?? null,
      homepage: meta.homepage ?? null,
      version: entry.mod?.version ?? meta.version ?? null,
      enabled,
      ready,
      loadError: entry.loadError,
      checkedAt: entry.checkedAt || null,
      checking: entry.checking !== null,
      checks,
      operation: entry.operation,
      builtIn: meta.builtIn === true,
      // feature.json "summary": one sentence on what it is for (the overview's row); "icon": a Lucide name the window
      // knows (an unknown one gets the puzzle piece). Only plain names pass.
      summary: textOf(meta.summary),
      icon: typeof meta.icon === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(meta.icon) ? meta.icon : null,
      // feature.json "panel": the window renders its own settings component of that name (a fixed list in the
      // window; an unknown name shows the usual rows). Only a plain name passes, never markup or a path.
      panel: typeof meta.panel === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(meta.panel) ? meta.panel : null,
      options: optionsOf(meta.id).map(o => ({
        id: o.id,
        label: o.label,
        description: o.description ?? null,
        value: optionValue(meta.id, o.id),
      })),
    }
    const actions = Object.entries(entry.mod?.actions ?? {})
      .filter(([, a]) => !a.available || a.available(base))
      .map(([id, a]) => ({ id, label: a.label, title: a.title ?? null, description: a.description ?? null, kind: a.kind ?? 'secondary', confirm: a.confirm ?? null, placement: a.placement ?? 'row' }))
    return { ...base, actions }
  }

  function startOperation(entry, actionId) {
    if (entry.operation?.phase === 'running') return { error: 'busy' }
    const steps = actionId === 'setup' ? null : entry.mod?.actions?.[actionId]
    if (actionId !== 'setup' && !steps) return { error: 'unknown-action' }
    markUsed(entry.meta.id)
    const op = {
      action: actionId,
      phase: 'running',
      message: null,
      step: null,
      log: [],
      startedAt: Date.now(),
      finishedAt: null,
    }
    entry.operation = op
    const handle = {
      log(line) {
        op.log.push(String(line))
        if (op.log.length > LOG_LINES) op.log.splice(0, op.log.length - LOG_LINES)
      },
      progress(message) {
        op.message = message
      },
    }
    const runOne = async id => {
      const action = entry.mod.actions[id]
      op.step = id
      handle.log(`> ${action.label?.en ?? id}`)
      await action.run(entry.ctx, handle)
    }
    ;(async () => {
      let failure = null
      try {
        if (actionId === 'setup') {
          // Fix one missing check after the other; a fixed step can change what the later ones see.
          const tried = new Set()
          for (;;) {
            const checks = await refreshChecks(entry, true)
            const next = checks.find(c => c.state !== 'ok' && c.state !== 'skipped' && c.action && !tried.has(c.action) && entry.mod.actions[c.action])
            if (!next) break
            tried.add(next.action)
            await runOne(next.action)
          }
        } else {
          await runOne(actionId)
        }
      } catch (error) {
        failure = error
        handle.log(`! ${String(error?.message ?? error)}`)
      }
      // The step counts as finished only with the checks that follow it, so the page shows the new state
      // (green ticks) the moment it sees "done", without a second click.
      op.step = null
      op.message = runtime.text('Checking again…', 'Wird erneut geprüft…')
      await refreshChecks(entry, true)
      op.finishedAt = Date.now()
      if (failure) {
        op.phase = 'failed'
        op.message = failure?.userMessage ?? runtime.text(String(failure?.message ?? failure))
      } else {
        op.phase = 'done'
        op.message = null
      }
    })()
    return { ok: true }
  }

  async function setEnabled(entry, enabled) {
    if (enabled) {
      const checks = await refreshChecks(entry, true)
      if (!entry.mod || !isReady(checks)) return { error: 'setup-required' }
    }
    state.extensions[entry.meta.id] = { ...state.extensions[entry.meta.id], enabled, ...(enabled ? { used: true } : {}) }
    saveState()
    try {
      await entry.mod?.onEnabledChange?.(entry.ctx, enabled)
    } catch (error) {
      console.error(`[void] extension ${entry.meta.id}:`, error)
    }
    return { ok: true }
  }

  /**
   * Whether "New in Void Code" may offer this extension's switch: only when it is new to the user. Not when it is
   * on or was ever used here. An extension first met since use is remembered (addedAt) and never used is new, also
   * when it needs no setup. One met before that may have been used without a trace: set up already (every required
   * check in place) counts as used.
   */
  async function isNewToUser(id) {
    if (loading) await loading
    const entry = entries.get(id)
    if (!entry?.mod) return false
    const stored = state.extensions[id] ?? {}
    if (stored.enabled === true || stored.used === true || stored.options) return false
    if (stored.addedAt) return true
    return !isReady(await refreshChecks(entry))
  }

  async function handle(method, url, body) {
    const parts = partsOf(url)
    const own = voidSettings?.handle(method, parts, body)
    if (own) return own
    const ofSkills = await skills?.handle(method, parts, body, new URLSearchParams(url.split('?')[1] ?? ''))
    if (ofSkills) return ofSkills
    if (parts[0] === 'v1' && parts[1] === 'whats-new' && whatsNew) {
      if (parts.length === 2 && method === 'GET') return [200, await whatsNew.view()]
      if (parts.length === 3 && parts[2] === 'seen' && method === 'POST') return [200, whatsNew.markSeen()]
      if (parts.length === 3 && parts[2] === 'current' && method === 'GET') return [200, whatsNew.current()]
      return [404, { ok: false, error: 'not-found' }]
    }
    if (parts[0] !== 'v1' || parts[1] !== 'extensions') return [404, { ok: false, error: 'not-found' }]
    if (parts.length === 2 && method === 'GET') {
      await Promise.all([...entries.values()].map(knownChecks))
      return [200, { ok: true, extensions: [...entries.values()].map(view) }]
    }
    const entry = entries.get(parts[2] ?? '')
    if (!entry) return [404, { ok: false, error: 'unknown-extension' }]
    if (method === 'GET' && parts.length === 3) {
      await knownChecks(entry)
      return [200, { ok: true, extension: view(entry) }]
    }
    if (method !== 'POST') return [405, { ok: false, error: 'method' }]
    let result
    if (parts[3] === 'check' && parts.length === 4) {
      await refreshChecks(entry, true)
      result = { ok: true }
    } else if (parts[3] === 'enabled' && parts.length === 4 && typeof body?.enabled === 'boolean') {
      result = await setEnabled(entry, body.enabled)
    } else if (parts[3] === 'options' && parts.length === 4 && typeof body?.id === 'string' && typeof body?.value === 'boolean') {
      result = await setOption(entry, body.id, body.value)
    } else if (parts[3] === 'actions' && parts.length === 5) {
      result = startOperation(entry, parts[4])
    } else {
      return [404, { ok: false, error: 'not-found' }]
    }
    if (result.error) return [409, { ok: false, error: result.error, extension: view(entry) }]
    return [200, { ok: true, extension: view(entry) }]
  }

  /** Runs every extension's checks that are not fresh, so the page has them when it opens. */
  const warmUp = () => Promise.all([...entries.values()].map(e => refreshChecks(e)))

  return { load, handle, entries, state, isNewToUser, warmUp }
}

/** An { en, de } text from feature.json, or null. */
function textOf(value) {
  if (!value || typeof value.en !== 'string') return null
  return { en: value.en, ...(typeof value.de === 'string' ? { de: value.de } : {}) }
}

export function listen(host, port = PORT) {
  const server = http.createServer((req, res) => {
    if (!loopbackHost(req.headers.host)) return res.writeHead(403).end()
    const origin = allowedOrigin(req.headers.origin)
    if (req.headers.origin && !origin) return res.writeHead(403).end()
    const forSkills = partsOf(req.url).slice(0, 2).join('/') === 'v1/skills'
    if (forSkills && !windowOrigin(req.headers.origin)) return res.writeHead(403).end()
    const headers = {
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': origin ?? WINDOW_ORIGIN,
      'Access-Control-Allow-Private-Network': 'true',
      Vary: 'Origin',
    }
    if (req.method === 'OPTIONS') {
      return res.writeHead(204, { ...headers, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type' }).end()
    }
    // Joined before it is read as text: a chunk can end in the middle of a letter.
    const chunks = []
    let size = 0
    const limit = forSkills ? MAX_SKILL_BODY : MAX_BODY
    req.on('data', chunk => {
      size += chunk.length
      if (size <= limit) return chunks.push(chunk)
      // A skill text that is too long is read to its end and thrown away, so that the window gets an answer it has
      // words for; a connection that is cut reads there as a service that doesn't answer. Nothing endless is read.
      chunks.length = 0
      if (!forSkills || size > 16 * limit) req.destroy()
    })
    req.on('end', async () => {
      let status = 200
      let payload
      try {
        if (size > limit) {
          status = 413
          payload = { ok: false, error: 'too-long' }
        } else {
          const body = size > 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null
          ;[status, payload] = await host.handle(req.method ?? 'GET', req.url ?? '/', body)
        }
      } catch (error) {
        status = 500
        payload = { ok: false, error: String(error?.message ?? error) }
      }
      res.writeHead(status, { ...headers, 'Content-Type': 'application/json' }).end(JSON.stringify(payload))
    })
  })
  // Another Void Code server already holds the port: that one answers, this one stays quiet.
  server.on('error', () => {})
  server.listen(port, '127.0.0.1')
  server.unref()
  return server
}

/** Entry point used by void/host.mjs. */
export async function startExtensionHost(rootUrl) {
  const root = fileURLToPath(rootUrl)
  const features = JSON.parse(fs.readFileSync(path.join(root, 'features.json'), 'utf8'))
  let host = null
  const whatsNew = createWhatsNew({
    file: path.join(root, 'whats-new.json'),
    seenFile: path.join(runtime.paths.void, 'whats-new-seen.json'),
    isNewExtension: id => host?.isNewToUser(id) ?? false,
  })
  const voidSettings = createVoidSettings({ whatsNewFile: path.join(root, 'whats-new.json') })
  const skills = createSkills()
  host = createHost({ featuresDir: path.join(root, 'features'), features, whatsNew, voidSettings, skills })
  // Only the server that holds the port works on the skills; a second one must not take back what the first is doing.
  listen(host).once('listening', () => void skills.start())
  await host.load()
  // After the extensions put their current files in place, which the other programs are pointed at.
  runtime.refreshRegistrations()
  setTimeout(() => void host.warmUp(), WARM_UP_MS).unref()
  return host
}
