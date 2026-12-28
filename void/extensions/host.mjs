// Void Code's extension host. Runs inside Void Code's own server, starts every extension and answers the
// settings pages of the features over a small local web service (127.0.0.1 only).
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
//     onTakeOver(ctx)           optional: this server takes over from another one that answered until now, so the
//                               switches may not be as they were at start(); once
// ctx: id, folder, paths, enabled(), option(id), text, run, findPython, findClaude, addToPath, readJson, writeJson,
//      enabledNow() (the switch as it is stored, for a server that waits until another one is gone), copyFolder, compareVersions, marketplace { name, root(), put(entry), ensureInClaude(claude, onLine) },
//      claudeJson(claude, args, onLine), claudePlugin(claude, id)
// feature.json "unreleased": true is a part that is still being built. It is started and answers under its own name, but
// no list has it: no settings page, no news.
// feature.json "platforms": the systems the feature is there on (platform.mjs). Elsewhere it is listed as "unsupported": not
// loaded, off whatever the stored switch says, and nothing can be switched, set or started. The stored switch stays.
// The host adds the `setup` step: run the fixing step of every check that is not in place, in order.
// One failing extension never stops the app or the other extensions, and one that hangs never holds them up: start() and
// checks() have a time limit (LIMITS). Checks that take too long say so and are tried again later, up to MAX_HANGING times;
// the ones known before stay until then. Steps the user starts have none, an installation may take as long as it takes.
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
import { note, openLog } from './log.mjs'
import { isSupported } from './platform.mjs'
import { servicePort, waitForPort } from './ports.mjs'
import { createWhatsNew } from './whats-new.mjs'
import { createVoidSettings } from './void-settings.mjs'
import { createSkills } from './skills/index.mjs'

export const PORT = servicePort('extensions')
const STATE_FILE = path.join(runtime.paths.void, 'extensions.json')
const CHECKS_FRESH_MS = 60_000
// The first checks run a little after start, so the settings pages open at once without slowing the start.
const WARM_UP_MS = 15_000
/**
 * How long to wait, in milliseconds.
 *   answer   the page's request for checks that never ran since the start; after that it gets "still checking" and the
 *            result with a later poll. A slow PC needs longer now and then, so this is no error.
 *   start    an extension's start() before the next one starts; it goes on in the background
 *   checks   an extension's checks() before they count as hanging. Every program they run has its own, shorter limit, so
 *            only something unexpected gets here. If they end after all, their result still counts.
 *   change   the page's request to turn a switch or an option, while the extension puts it into effect. The new value is
 *            stored by then; what the extension still does goes on. Longer than the programs it runs for that may take.
 *   retry    the first wait before trying again; doubled each time, up to ten times as long
 */
export const LIMITS = Object.freeze({ answer: 15_000, start: 20_000, checks: 180_000, change: 240_000, retry: 30_000 })
// Checks that never end can not be stopped, only left alone; no more than this many of one extension at a time.
const MAX_HANGING = 3
// How often in a row "not ready" is doubted because a program did not answer in time. Then it is shown as it is.
const MAX_DOUBTS = 2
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

/** Resolves when `work` is done, at the latest after `ms`: true when it was done in time. `work` goes on. */
function within(ms, work) {
  let timer
  const late = new Promise(resolve => {
    timer = setTimeout(() => resolve(false), ms)
    timer.unref()
  })
  return Promise.race([work.then(() => true, () => true), late]).finally(() => clearTimeout(timer))
}

const hostRow = (state, required, title, detail) => ({ id: 'host', icon: 'alert', title, required, state, detail })
const STILL_CHECKING = hostRow('warning', false, runtime.text('Check', 'Prüfung'), runtime.text('Takes a little longer right now, the result follows.', 'Dauert gerade etwas länger, das Ergebnis kommt nach.'))
const TOO_SLOW = hostRow('warning', false, runtime.text('Check', 'Prüfung'), runtime.text('Takes too long right now, Void Code will try again.', 'Dauert gerade zu lange, wird erneut versucht.'))
const STUCK = hostRow('warning', false, runtime.text('Check', 'Prüfung'), runtime.text('No longer answers. Restart Void Code to check again.', 'Antwortet nicht mehr. Starte Void Code neu, dann wird wieder geprüft.'))

const partsOf = url => (url ?? '/').split('?')[0].split('/').filter(Boolean)

export function createHost({ featuresDir, features, stateFile = STATE_FILE, whatsNew = null, voidSettings = null, skills = null, checksFreshMs = CHECKS_FRESH_MS, limits = LIMITS, system = undefined }) {
  const state = runtime.readJson(stateFile, { version: 1, extensions: {} })
  state.extensions ??= {}
  const saveState = () => runtime.writeJson(stateFile, state)
  /** While another server answers, the switches change there: read before this one takes over (listen). */
  const reloadState = () => {
    const stored = runtime.readJson(stateFile, null)
    if (stored && typeof stored.extensions === 'object' && stored.extensions) state.extensions = stored.extensions
  }
  const entries = new Map()
  /** What the window may list. */
  const released = () => [...entries.values()].filter(({ meta }) => meta.unreleased !== true)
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
    enabledNow: () => runtime.readJson(stateFile, state)?.extensions?.[id]?.enabled === true,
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
    // All of them at once: the page lists every extension from the first answer on.
    for (const meta of features) {
      if (!meta.extension) continue
      const folder = path.join(featuresDir, meta.id)
      const entry = {
        meta, folder, ctx: contextFor(meta.id, folder), mod: null, operation: null, loadError: null,
        unsupported: !isSupported(meta, system),
        // Resolves when it is loaded and started, or when that took too long.
        loaded: null, setLoaded: null,
        // The last known checks. late: the last try took too long; retryAt, tries, retryTimer: when the next one is due.
        checks: null, checkedAt: 0, late: false, tries: 0, doubts: 0, retryAt: 0, retryTimer: null,
        // running: the checks under way ({ number, done }); queued: the next ones, waiting for those; hanging: given up
        // and not ended yet; answerBy: until when the page waits for the first ones.
        running: null, queued: null, hanging: 0, started: 0, shown: 0, answerBy: 0,
      }
      entry.loaded = new Promise(resolve => {
        entry.setLoaded = resolve
      })
      entries.set(meta.id, entry)
      if (entry.unsupported) entry.setLoaded()
    }
    for (const entry of entries.values()) {
      if (entry.unsupported) {
        note(`${entry.meta.id}: not available on this system`)
        continue
      }
      const since = Date.now()
      const inTime = await within(limits.start, loadOne(entry))
      entry.setLoaded()
      if (inTime) note(`${entry.meta.id}: started in ${Date.now() - since} ms${entry.loadError ? ` with an error: ${entry.loadError}` : ''}`)
      else warn(entry, `has not started after ${Math.round(limits.start / 1000)} s; the others go on without it`)
    }
  }

  function warn(entry, text) {
    note(`${entry.meta.id}: ${text}`)
    console.warn(`[void] extension ${entry.meta.id}: ${text}`)
  }

  async function loadOne(entry) {
    const { meta, folder } = entry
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

  /** Runs the checks. The returned promise resolves when they are done or given up, never later than limits.checks. */
  function beginChecks(entry) {
    // Everything started before still hangs: leave it at that until one of them ends. The page says so (STUCK).
    if (entry.hanging >= MAX_HANGING) return Promise.resolve()
    const run = { number: ++entry.started, done: null }
    const since = Date.now()
    entry.running = run
    entry.retryAt = 0
    clearTimeout(entry.retryTimer)
    run.done = new Promise(resolve => {
      const over = () => {
        if (entry.running === run) entry.running = null
        resolve()
      }
      let givenUp = false
      const limit = setTimeout(() => {
        givenUp = true
        entry.hanging++
        entry.late = true
        const last = entry.hanging >= MAX_HANGING
        warn(entry, `its checks have not ended after ${Math.round(limits.checks / 1000)} s${last ? '; not tried again until one of them ends or Void Code restarts' : ''}`)
        if (!last) tryLater(entry)
        over()
      }, limits.checks)
      limit.unref()
      runtime
        .watchPrograms(async () => entry.mod.checks(entry.ctx))
        .catch(error => ({
          value: [hostRow('error', true, runtime.text('Check failed', 'Prüfung fehlgeschlagen'), String(error?.message ?? error))],
          timedOut: 0,
        }))
        .then(({ value, timedOut }) => {
          clearTimeout(limit)
          if (givenUp) {
            entry.hanging--
            warn(entry, `its checks ended after ${Math.round((Date.now() - since) / 1000)} s after all`)
          }
          // Checks that began later have said more already.
          if (run.number > entry.shown) {
            // On a busy PC a program that did not answer in time looks like one that is not there. What was known
            // stays, and it is asked again, instead of offering to install what is installed.
            if (timedOut > 0 && !isReady(value) && entry.doubts < MAX_DOUBTS) {
              entry.doubts++
              entry.late = true
              warn(entry, `${timedOut} program(s) of its checks did not answer in time`)
              tryLater(entry)
            } else {
              Object.assign(entry, { checks: value, checkedAt: Date.now(), shown: run.number, late: false, tries: 0, doubts: 0, retryAt: 0 })
              clearTimeout(entry.retryTimer)
            }
          }
          // An old one ended, but what it says is out of date: there is room for a new try again.
          if (givenUp && entry.late && !entry.running && !entry.retryAt) tryLater(entry)
          over()
        })
    })
    return run.done
  }

  /** The next try after checks that took too long, also when no page asks. */
  function tryLater(entry) {
    const wait = Math.min(limits.retry * 2 ** entry.tries, limits.retry * 10)
    entry.tries++
    entry.retryAt = Date.now() + wait
    clearTimeout(entry.retryTimer)
    entry.retryTimer = setTimeout(() => {
      entry.retryAt = 0
      void refreshChecks(entry)
    }, wait)
    entry.retryTimer.unref()
  }

  // A forced check always starts after anything that ran before it, so it sees what a step just changed; a page asking
  // in the meantime waits for that answer instead of getting the one from before. One that waits is enough for everybody
  // who asks until it starts. What came out is in entry.checks and entry.late.
  function refreshChecks(entry, force = false) {
    if (!entry.mod) return Promise.resolve()
    if (entry.queued) return entry.queued
    if (!force) {
      if (entry.running) return entry.running.done
      if (Date.now() < entry.retryAt) return Promise.resolve()
      if (entry.checks && !entry.late && Date.now() - entry.checkedAt < checksFreshMs) return Promise.resolve()
      return beginChecks(entry)
    }
    if (!entry.running) return beginChecks(entry)
    entry.queued = (async () => {
      while (entry.running) await entry.running.done
      entry.queued = null
      return beginChecks(entry)
    })()
    return entry.queued
  }

  // What the page gets: the checks known now. Older ones are renewed in the background (view.checking), and the page
  // picks up the new ones with its next poll. Only an extension never checked since start waits for its first checks,
  // and only for a while, so that a slow or hanging one never holds up the answer about the others.
  async function knownChecks(entry) {
    entry.answerBy ||= Date.now() + limits.answer
    const first = entry.loaded.then(() => refreshChecks(entry))
    const left = entry.answerBy - Date.now()
    if (entry.checks === null && !entry.late && left > 0) await within(left, first)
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
    await putIntoEffect(entry, () => entry.mod?.onOptionChange?.(entry.ctx, optionId, value))
    return { ok: true }
  }

  /** Another server answered until now. Whoever has to know hears it after its own start. */
  async function takeOver() {
    reloadState()
    await Promise.all([...entries.values()].map(async entry => {
      await entry.loaded
      if (entry.mod?.onTakeOver) await putIntoEffect(entry, () => entry.mod.onTakeOver(entry.ctx))
    }))
  }

  /** Tells the extension about a change. One that hangs (or fails) there never keeps the page without an answer. */
  async function putIntoEffect(entry, work) {
    const told = (async () => work())().catch(error => console.error(`[void] extension ${entry.meta.id}:`, error))
    if (!(await within(limits.change, told))) warn(entry, `has not put a change into effect after ${Math.round(limits.change / 1000)} s`)
  }

  /** What feature.json says about it. */
  const factsOf = ({ meta, mod }) => ({
    id: meta.id,
    name: meta.name,
    description: meta.description,
    author: meta.author ?? null,
    license: meta.license ?? null,
    homepage: meta.homepage ?? null,
    version: mod?.version ?? meta.version ?? null,
    builtIn: meta.builtIn === true,
    // feature.json "summary": one sentence on what it is for, next to its switch; "icon": a Lucide name the window
    // knows (an unknown one gets the puzzle piece). Only plain names pass.
    summary: textOf(meta.summary),
    icon: typeof meta.icon === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(meta.icon) ? meta.icon : null,
    // feature.json "panel": the window renders its own settings component of that name (a fixed list in the
    // window; an unknown name shows the usual rows). Only a plain name passes, never markup or a path.
    panel: typeof meta.panel === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(meta.panel) ? meta.panel : null,
  })

  function view(entry) {
    const { meta } = entry
    if (entry.unsupported) return { ...factsOf(entry), enabled: false, ready: false, unsupported: true, loadError: null, checkedAt: null, checking: false, checks: [], operation: null, options: [], actions: [] }
    const enabled = state.extensions[meta.id]?.enabled === true
    const known = entry.checks
    // Not known yet: one that is switched on was set up, so a slow check does not make it look as if it were not.
    const ready = known ? entry.mod !== null && isReady(known) : enabled && !entry.loadError
    const checks = [...(known ?? []), ...(entry.loadError && !known ? [] : entry.late ? [entry.hanging >= MAX_HANGING ? STUCK : TOO_SLOW] : known ? [] : [STILL_CHECKING])]
    const base = {
      ...factsOf(entry),
      enabled,
      ready,
      loadError: entry.loadError,
      checkedAt: entry.checkedAt || null,
      checking: entry.running !== null || entry.queued !== null,
      checks,
      operation: entry.operation,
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
            await refreshChecks(entry, true)
            if (entry.late && !entry.checks) {
              throw Object.assign(new Error('the checks take too long'), {
                userMessage: runtime.text('Checking takes too long right now. Try again in a few minutes.', 'Die Prüfung dauert gerade zu lange. Versuch es in ein paar Minuten noch einmal.'),
              })
            }
            const next = (entry.checks ?? []).find(c => c.state !== 'ok' && c.state !== 'skipped' && c.action && !tried.has(c.action) && entry.mod.actions[c.action])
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
      // Everything was in place a moment ago: then a slow check does not keep the user waiting.
      const known = entry.checks !== null && isReady(entry.checks)
      const checked = refreshChecks(entry, true)
      if (known) await within(limits.answer, checked)
      else await checked
      if (!entry.mod || !entry.checks || !isReady(entry.checks)) return { error: 'setup-required' }
    }
    state.extensions[entry.meta.id] = { ...state.extensions[entry.meta.id], enabled, ...(enabled ? { used: true } : {}) }
    saveState()
    await putIntoEffect(entry, () => entry.mod?.onEnabledChange?.(entry.ctx, enabled))
    return { ok: true }
  }

  /**
   * Whether "New in Void Code" may offer this extension's switch: only when it is new to the user. Not when it is
   * on or was ever used here. An extension first met since use is remembered (addedAt) and never used is new, also
   * when it needs no setup. One met before that may have been used without a trace: set up already (every required
   * check in place) counts as used.
   */
  async function isNewToUser(id) {
    const entry = entries.get(id)
    if (!entry || entry.meta.unreleased === true) return false
    await entry.loaded
    if (!entry.mod) return false
    const stored = state.extensions[id] ?? {}
    if (stored.enabled === true || stored.used === true || stored.options) return false
    if (stored.addedAt) return true
    await knownChecks(entry)
    // Still not known: better plain news than a switch for something the user may have had for weeks.
    return entry.checks !== null && !isReady(entry.checks)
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
      await Promise.all(released().map(knownChecks))
      return [200, { ok: true, extensions: released().map(view) }]
    }
    const entry = entries.get(parts[2] ?? '')
    if (!entry) return [404, { ok: false, error: 'unknown-extension' }]
    if (method === 'GET' && parts.length === 3) {
      await knownChecks(entry)
      return [200, { ok: true, extension: view(entry) }]
    }
    if (method !== 'POST') return [405, { ok: false, error: 'method' }]
    if (entry.unsupported) return [409, { ok: false, error: 'not available on this system', extension: view(entry) }]
    // The page lists an extension that is still starting; a switch turned meanwhile must reach it, not get lost.
    await entry.loaded
    let result
    if (parts[3] === 'check' && parts.length === 4) {
      // What takes longer comes with the page's next polls (view.checking).
      await within(limits.answer, refreshChecks(entry, true))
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
  const warmUp = () => Promise.all(released().map(e => refreshChecks(e)))

  return { load, handle, entries, state, reloadState, takeOver, isNewToUser, warmUp }
}

/** An { en, de } text from feature.json, or null. */
function textOf(value) {
  if (!value || typeof value.en !== 'string') return null
  return { en: value.en, ...(typeof value.de === 'string' ? { de: value.de } : {}) }
}

/**
 * Answers the window on this port. While another Void Code server holds it, that one answers and this one stays quiet; it
 * takes over when the port gets free, for example when the app restarted before its old server had quite ended.
 */
export function listen(host, port = PORT, { retryMs } = {}) {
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
  server.listen(port, '127.0.0.1')
  server.unref()
  let waited = false
  server.once('listening', () => {
    note(`answers on port ${server.address()?.port}`)
    if (waited) void host.takeOver?.()
  })
  return waitForPort(server, port, {
    retryMs,
    onBusy: error => {
      waited = true
      note(`port ${port} is not free (${error?.code}); waiting for it`)
    },
    onWait: () => host.reloadState?.(),
  })
}

/** Entry point used by void/host.mjs. */
export async function startExtensionHost(rootUrl) {
  const root = fileURLToPath(rootUrl)
  const features = JSON.parse(fs.readFileSync(path.join(root, 'features.json'), 'utf8'))
  let host = null
  openLog(path.join(runtime.paths.void, 'host.log'))
  note('start')
  const whatsNew = createWhatsNew({
    file: path.join(root, 'whats-new.json'),
    seenFile: path.join(runtime.paths.void, 'whats-new-seen.json'),
    isNewExtension: id => host?.isNewToUser(id) ?? false,
  })
  const voidSettings = createVoidSettings({ whatsNewFile: path.join(root, 'whats-new.json') })
  const skills = createSkills()
  host = createHost({ featuresDir: path.join(root, 'features'), features, whatsNew, voidSettings, skills })
  // Only the server that holds the port works on the skills; a second one must not take back what the first is doing.
  // When it takes over later, "listening" comes then, and once.
  // Until then the other programs also stay pointed at that server's files; and it is done after the extensions put
  // their current ones in place.
  const loaded = host.load()
  listen(host).once('listening', () => {
    void skills.start()
    loaded.then(() => runtime.refreshRegistrations(), () => {})
  })
  await loaded
  setTimeout(() => void host.warmUp(), WARM_UP_MS).unref()
  return host
}
