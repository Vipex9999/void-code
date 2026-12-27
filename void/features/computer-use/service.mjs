// Computer use, the part inside Void Code's server: one local service (127.0.0.1:24862) between the threads'
// MCP servers (mcp.mjs), the native engine (engine/client.mjs) and the overlay in the desktop window
// (overlay.cjs).
//
// It owns everything that decides: which apps each thread may use (granted per thread, kept in memory
// only), which thread has the screen (one at a time), hiding the apps that are not granted while a thread
// has the screen and bringing them back afterwards, the tier check before every action, and the end of a
// takeover (the turn ended, Esc, the thread's MCP server went away, or nothing happened for a while).
//
// An action goes to a spot of the last picture (coordinate) or to a button or field by its name or number (target,
// targets.mjs). Never a wrong click: the engine has to find exactly that element, in sight, usable, at rest, and at the
// point; then the rules for the app under the point hold as for any click. Clicks are always made with the real mouse.
// A batch ends at the first doubt and before buttons that delete, send, pay or publish (policy.mjs, isSensitive).
//
// A result brings the new state along, often only what changed (changes.mjs). What the model has been given is kept for
// that and for the check of a click by its place: only what really reached it counts, and only once it can have looked.
//
// Every tool call leaves one line of figures (never content) in <data>/metrics.jsonl, see metrics.mjs.
//
// Every request needs the token from <data>/token, and requests that carry an Origin header (web pages)
// are refused, so only local programs started by Void Code can drive the computer.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { changedList, givenPart, knownList, PARTS, partsOf, partsText } from './changes.mjs'
import { Engine, ToolError } from './engine/client.mjs'
import { ownMarks } from './marks.mjs'
import { createMetrics } from './metrics.mjs'
import * as policy from './policy.mjs'
import { aimOf, FIELDS, has, LIST, listText, parseTarget, plain, pointOf, readBack, refusal, sameAs, sameField } from './targets.mjs'
import { servicePort } from '../../extensions/ports.mjs'

export const PORT = servicePort('computerUse')
const IDLE_RELEASE_MS = 3 * 60_000
const WATCH_EVERY_MS = 1000
const HIDE_SETTLE_MS = 260 // Windows' minimise animation; a screenshot right after would still show it
const APP_START_MS = 10_000

// Waiting until the screen is quiet, with an engine that can: until nothing changed for firstMs after the action, or for
// quietMs after the last change, at most timeoutMs. Without `whole` only the app in front counts, with its menus and dialogs.
const SETTLE = { firstMs: 250, quietMs: 120, timeoutMs: 2000 }
const SETTLE_APP_START = { firstMs: 250, quietMs: 300, timeoutMs: 2000 } // a new window is often empty at first
const SETTLE_HIDE = { whole: true, firstMs: 80, quietMs: 80, timeoutMs: 600 }
// What changes the screen: afterwards the engine waits, and the result brings a new picture.
const ACTS = new Set(['left_click', 'double_click', 'triple_click', 'right_click', 'middle_click', 'mouse_move', 'left_click_drag', 'left_mouse_down', 'left_mouse_up', 'scroll', 'type', 'key', 'hold_key', 'open_application'])
// What comes back after an action: auto is picture and list, or what changed of them.
const LOOKS = new Set(['auto', 'picture', 'elements', 'none'])
const APPEARS_MS = 1000 // so long a batch looks for a name that its last action may have brought up
const FOCUS_MS = 600 // so long a clicked field has to get the keyboard
const LEAVES_MS = 250 // so long the keyboard has to leave a field after a tab or a line break; then it stayed there
const ANSWERS_MS = 3000 // so long an app that is busy gets to say again what has the keyboard, before nothing is typed into it
const READ_MS = 600 // so long an app has to show the last characters it was sent
const LATE_MS = 600 // so long a browser needs to name what is in a page, or an app what is in its first window, once somebody asked
const LOADS_MS = 3000 // so long an app that names next to nothing yet may load what describes it (Explorer: 2 s)
const FEW = 5 // elements: the frame of a window and little else
const POLL_MS = 100
const MOST_REFS = 2000 // elements the service remembers per thread, as many as the engine
// Nothing was done, and what is on the screen now helps: the list goes along with these refusals.
const DOUBTS = new Set(['target', 'timeout', 'sensitive'])
const START_MENU_FRESH_MS = 5 * 60_000

const fail = (message, kind) => {
  throw new ToolError(message, kind)
}
/** Something was done (`done`), but it did not come out as meant: said, and no batch goes on after it. */
const failAfter = (done, message, kind) => {
  throw Object.assign(new ToolError(message, kind), { done })
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
const STOPPED = 'The user stopped computer use with Esc. Do not continue with the computer; tell the user where you stopped and wait for their answer.'
// Void Code's own window (same rule as the extension host).
// A web page that points its own name at 127.0.0.1 (DNS rebinding) sends no Origin to "its own" server, but its Host
// header still carries that name.
const loopbackHost = host => !host || /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host)
export const windowOrigin = origin => /^t3code(-dev)?:\/\//.test(origin) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)

const SELECTION_EXTRAS = new Set(['clipboardRead', 'clipboardWrite', 'systemKeys'])

/** The ticks the approval card sends: { id, apps: [names], extras: [rights] }, or null when it is not that. */
export function parseSelection(raw) {
  let value
  try {
    value = JSON.parse(String(raw ?? ''))
  } catch {
    return null
  }
  if (!value || typeof value !== 'object') return null
  const id = typeof value.id === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(value.id) ? value.id : null
  if (!id || !Array.isArray(value.apps) || !Array.isArray(value.extras ?? [])) return null
  const apps = value.apps.filter(name => typeof name === 'string' && name.length > 0 && name.length <= 200).slice(0, 50)
  const extras = (value.extras ?? []).filter(extra => SELECTION_EXTRAS.has(extra))
  return { id, apps, extras }
}

const CARD_ID = /^[A-Za-z0-9-]{16,64}$/
const TIERS = new Set(['full', 'click', 'read'])
const RISKS = new Set(['runs-anything', 'web'])
const shortText = (value, max) => (typeof value === 'string' && value.length <= max ? value : null)

/**
 * An approval card the MCP server asks Void Code's window to show itself (for providers that do not pass MCP
 * elicitations on to T3 Code, such as Antigravity), in the shape of the card line of mcp.mjs; null when it is not one.
 */
export function parseAskCard(value) {
  if (!value || typeof value !== 'object') return null
  const id = typeof value.id === 'string' && CARD_ID.test(value.id) ? value.id : null
  if (!id || !Array.isArray(value.apps) || value.apps.length > 50 || !Array.isArray(value.extras ?? [])) return null
  const apps = []
  for (const raw of value.apps) {
    const app = shortText(raw?.app, 200)
    if (!app || !TIERS.has(raw.tier)) return null
    apps.push({ app, tier: raw.tier, risk: RISKS.has(raw.risk) ? raw.risk : null, icon: shortText(raw.icon, 2000), path: shortText(raw.path, 2000) })
  }
  const extras = value.extras ?? []
  if (extras.some(extra => !SELECTION_EXTRAS.has(extra))) return null
  if (!apps.length && !extras.length) return null
  return { v: 1, kind: 'access', id, apps, extras: [...new Set(extras)], reason: (shortText(value.reason, 2000) ?? '').trim() }
}

// T3 Code's thread ids; the engine reads them from another process, so they are checked before use.
const THREAD_ID = /^[A-Za-z0-9_.:-]{1,200}$/

const NOT_OURS = 'Computer use works only in Void Code threads.'

// ---- the service ----

// With "Show when sharing the screen" on, the screenshots show Void Code's own marks too; the model is told once per
// thread what they are. (Windows can leave a window out of all captures or none, not out of ours only.)
const OWN_MARKS = " The gold frame around the screen, the bar at its top, the gold cursor and a small Void Code window at the top right (when shown) are Void Code's own: ignore them and do not click them."

export function createService({ engineExe, building = () => null, enabled, compact = () => false, shared = () => false, dataDir, t3Db, spawnEngine, threadWaitMs = 1500, sameAnswerMs = 800, appStartMs = APP_START_MS }) {
  let compactNow = false
  let sharedNow = false
  let shownSince = 0
  // Void Code's own small window, when the pictures show it (compactNow and sharedNow).
  let ownWindows = []
  const engine = new Engine({
    exe: engineExe,
    launch: spawnEngine,
    building,
    onEvent: event => {
      if (event.event === 'escape') void release('escape')
      if (event.event === 'exit' && holder) {
        // The engine gave the windows back as it ended; nothing is hidden any more.
        hidden = []
        saveHidden()
        void release('engine')
      }
      // A new engine counts its elements from 1 again.
      if (event.event === 'exit') {
        asked.clear()
        for (const s of sessions.values()) {
          s.refs.clear()
          s.laterRefs.clear()
          forget(s)
        }
      }
    },
  })

  // ---- what is measured of a call (metrics.mjs) ----

  const metrics = createMetrics({ file: path.join(dataDir, 'metrics.jsonl') })
  const meters = new AsyncLocalStorage()
  let takes = metrics.lastTake // one number per takeover of the screen
  // Time in the engine: while at least one of the call's requests is out, so two at once count once.
  const engineCall = engine.call.bind(engine)
  engine.call = async (...args) => {
    const meter = meters.getStore()
    if (!meter) return engineCall(...args)
    if (meter.busy++ === 0) meter.since = performance.now()
    try {
      return await engineCall(...args)
    } finally {
      if (--meter.busy === 0) meter.engineMs += performance.now() - meter.since
    }
  }
  /** A deliberate wait inside a call: waitMs for the agent's own `wait`, pauseMs for ours. */
  async function pause(ms, field = 'pauseMs') {
    const meter = meters.getStore()
    const from = performance.now()
    await sleep(ms)
    if (meter) meter[field] += performance.now() - from
  }

  const sessions = new Map()
  // The thread the engine's pictures are for: it keeps one set per display.
  let viewer = null
  // Windows whose app was asked for its elements before (namesPartsLate).
  const asked = new Set()
  let holder = null
  let hidden = []
  // Apps that are not granted are on the screen and the engine cannot put them aside: no pictures of it then.
  let exposed = false
  let lastActivity = 0
  let watchTimer = null
  let cursor = null
  // The user's desktop when the screen was taken: every window and whether it was minimised. Windows of granted apps
  // that opened or came up meanwhile go back down when the screen is handed back, unless open_application was told
  // to keep its app open (keepOpen, app names). Windows Void Code hid come back as before (hidden).
  let baseline = null
  let keepOpen = new Set()
  // Windows has one pointer for the user and Void Code. userPointer: where the user had it; parked: where the last
  // action left it. Once the user moves the mouse while Void Code works, the pointer goes back to them after each
  // click, scroll or drag; at the end it goes back to where the user had it. A button the user presses goes where their
  // hand is also while the pointer is parked after a click or a scroll: the engine sees to it. After mouse_move, a drag or
  // left_mouse_up it does not: the pointer was to be there, and what the user presses goes where they see it.
  let userPointer = null
  let parked = null
  let userMoved = false
  // Where the last action was made: a button that goes down or up on its own means this place, wherever the user has the
  // pointer meanwhile.
  let aimed = null
  const overlays = new Set()
  const attached = new Map()
  const hiddenFile = path.join(dataDir, 'hidden.json')
  const tokenFile = path.join(dataDir, 'token')

  fs.mkdirSync(dataDir, { recursive: true })
  const token = crypto.randomBytes(24).toString('hex')

  function writeToken() {
    try {
      fs.writeFileSync(tokenFile, token, { mode: 0o600 })
    } catch (error) {
      console.error('[void] computer-use: the token could not be written:', error?.message ?? error)
    }
  }

  /** Agents read the file before each request. While it does not say ours (it could not be written then), none gets in. */
  function healToken() {
    let there = null
    try {
      there = fs.readFileSync(tokenFile, 'utf8')
    } catch {}
    if (there !== token) writeToken()
  }

  /**
   * Once, when this service has its port, and before it answers anybody. Until then the server from before a restart may
   * still answer there and work: its token has to stay the one in the file, and what it put aside is its own.
   */
  function takeOver() {
    writeToken()
    takes = Math.max(takes, metrics.lastTake)
    const exe = engineExe()
    if (exe && fs.existsSync(exe)) void serial(restoreLeftovers)
  }

  const saveHidden = () => {
    try {
      fs.writeFileSync(hiddenFile, JSON.stringify({ hwnds: hidden }))
    } catch {}
  }

  // One action at a time, from every thread: input from two places at once would mix.
  let chain = Promise.resolve()
  const serial = work => {
    const run = chain.then(work, work)
    chain = run.catch(() => {})
    return run
  }

  function session(thread) {
    let s = sessions.get(thread)
    if (!s) {
      s = { thread, apps: [], clipboardRead: false, clipboardWrite: false, systemKeys: false, display: 0, shot: null, later: null, seen: 0, whole: true, parts: 0, sending: null, list: null, sendingList: null, refs: new Map(), laterRefs: new Map(), laterRefsAt: 0, batch: null, ended: null, answeredAt: 0, stoppedAt: 0, take: null }
      sessions.set(thread, s)
    }
    return s
  }

  // ---- Void Code's database: is it one of its threads, is the thread's turn still running? ----

  let db = null
  let dbFailed = false
  const known = new Set()

  async function database() {
    if (!db) {
      const { DatabaseSync } = await import('node:sqlite')
      db = new DatabaseSync(t3Db, { readOnly: true })
    }
    return db
  }

  /**
   * Whether the thread is one of Void Code's own. The agents' settings that start the MCP server are shared with a
   * T3 Code on the same computer, and its threads must not drive the computer through Void Code: their approval card
   * would wait in a window that does not have the thread. A brand-new thread's row may come a moment after its agent, so
   * an unknown one is looked up again for a short while. Unreadable database: no.
   */
  async function knownThread(thread, waitMs = threadWaitMs) {
    if (!t3Db || known.has(thread)) return true
    for (const until = Date.now() + waitMs; ; await sleep(Math.min(150, Math.max(1, waitMs)))) {
      try {
        if ((await database()).prepare('select 1 from orchestration_v2_projection_threads where thread_id = ?').get(thread)) {
          known.add(thread)
          return true
        }
      } catch (error) {
        // Not there yet, or being written: worth another look, like a missing row.
        if (Date.now() >= until) console.error('[void] computer-use: threads could not be read:', error?.message ?? error)
      }
      if (Date.now() >= until) return false
    }
  }

  async function latestTurn(thread) {
    if (dbFailed || !t3Db || !fs.existsSync(t3Db)) return null
    try {
      const row = (await database())
        .prepare(`select status, started_at from orchestration_v2_projection_nodes where thread_id = ? and kind = 'root_turn' order by started_at desc limit 1`)
        .get(thread)
      return row ? { running: /^(running|pending|waiting)$/.test(String(row.status)), startedAt: Date.parse(row.started_at) || 0 } : null
    } catch {
      dbFailed = true
      return null
    }
  }

  async function stoppedStill(s) {
    if (!s.stoppedAt) return false
    const turn = await latestTurn(s.thread)
    const over = turn ? turn.startedAt > s.stoppedAt : Date.now() - s.stoppedAt > 60_000
    if (over) s.stoppedAt = 0
    return !over
  }

  function watch() {
    if (watchTimer) return
    watchTimer = setInterval(async () => {
      if (!holder) return
      const thread = holder
      if (Date.now() - lastActivity > IDLE_RELEASE_MS) return void serial(() => holder === thread && release('idle'))
      const turn = await latestTurn(thread)
      if (turn && !turn.running) void serial(() => holder === thread && release('turn-end'))
    }, WATCH_EVERY_MS)
    watchTimer.unref?.()
  }

  // ---- overlay ----

  function broadcast(event) {
    const line = `data: ${JSON.stringify(event)}\n\n`
    for (const res of overlays) res.write(line)
  }

  /** Shows the action in the overlay and gives its cursor a moment to glide there. */
  async function show(kind, point, extra = {}) {
    if (!overlays.size) return
    broadcast({ type: 'action', kind, x: point?.x, y: point?.y, ...extra })
    if (!point) return
    const distance = cursor ? Math.hypot(point.x - cursor.x, point.y - cursor.y) : 400
    cursor = { x: point.x, y: point.y }
    // The cursor goes on gliding while the engine already acts; after the action it waits for a quiet screen anyway.
    await pause(Math.max(90, Math.min(engine.can.settle ? 120 : 260, distance * 0.3)))
  }

  // ---- apps, windows, grants ----

  let startMenu = { at: 0, apps: [] }
  async function installedApps() {
    if (Date.now() - startMenu.at < START_MENU_FRESH_MS) return startMenu.apps
    const r = await engine.call('apps', {}, 30_000)
    startMenu = { at: Date.now(), apps: (r.apps ?? []).filter(a => a.name && !a.error).map(a => ({ ...a, alias: policy.appAlias(a.id) })) }
    return startMenu.apps
  }

  // Icons the approval card shows: a program file or a Start menu app id, nothing else, and only one that a request
  // for access found. Any web page can load an <img> from here without an Origin; it must not learn from it which
  // programs exist on this computer.
  const icons = new Map()
  const offered = new Set()
  const offer = target => {
    if (!target) return
    if (offered.size > 500) offered.clear()
    offered.add(lower(target))
  }
  async function appIcon(target) {
    const ok = /^[a-z]:\\[^<>"|?*]+\.exe$/i.test(target) || /^shell:AppsFolder\\[^<>"|?*]+$/i.test(target)
    if (!ok || !offered.has(lower(target)) || !engineExe() || !fs.existsSync(engineExe())) return null
    if (icons.has(target)) return icons.get(target)
    const png = await engine.call('icon', { target, size: 64 }).then(r => (r.data ? Buffer.from(r.data, 'base64') : null), () => null)
    if (icons.size > 200) icons.clear()
    icons.set(target, png)
    return png
  }

  const windows = async () => (await engine.call('windows')).windows ?? []
  const lower = s => String(s ?? '').toLowerCase()
  const point = c => (c && Number.isFinite(c.x) && Number.isFinite(c.y) ? { x: c.x, y: c.y } : null)
  const pointer = async () => point(await engine.call('cursor').catch(() => null))
  const near = (a, b) => Boolean(a && b) && Math.hypot(a.x - b.x, a.y - b.y) <= 2

  /** Before a click, scroll or drag: did the user move the mouse since the last action? From now on it is theirs. */
  async function notePointer() {
    const now = await pointer()
    if (now && parked && !near(now, parked)) {
      userPointer = now
      userMoved = true
    }
  }

  /** After it: a user who is using the mouse gets it back where they had it; otherwise it stays (hover menus stay open). */
  async function afterPointer(at) {
    if (userMoved && userPointer) {
      await engine.call('move', userPointer).catch(() => {})
      parked = userPointer
    } else parked = point(at)
    aimed = point(at)
  }

  /**
   * A click or a scroll at p. The engine gives the pointer back itself (back, user): by the time its answer is here the user's
   * hand is somewhere else already, and a pointer put to where it was would jump. For the same reason nothing is moved when
   * the engine did not press and the pointer never left the user.
   */
  async function pointAt(s, cmd, p, args) {
    const done = await input(s, cmd, { x: p.x, y: p.y, ...args, ...(userMoved ? { back: true } : {}) })
    const now = point(done.user) ?? (done.pressed === false ? await pointer() : null)
    if (done.user || (now && !near(now, p))) {
      if (done.user || userMoved) [userPointer, userMoved] = [now, true]
      parked = now
    } else await afterPointer(p)
    aimed = point(p)
    return done
  }

  /** The pointer for a button that goes down or up on its own: back where the last action left it, if the user moved it. */
  async function pointerThere() {
    const now = await engine.call('cursor')
    if (!aimed || near(now, aimed)) return now
    await notePointer()
    await engine.call('move', aimed)
    return aimed
  }
  // The program's own description ("Microsoft Excel"), else its file name without .exe.
  const appName = w => String(w?.description ?? '').trim() || String(w?.exe ?? '').replace(/\.exe$/i, '')
  const label = w => plain(appName(w) || w?.title) || 'an unknown window'

  function grantFor(s, w) {
    if (!w) return null
    const exe = lower(w.exe)
    return (
      s.apps.find(a => a.exes.includes(exe)) ??
      s.apps.find(a => !a.exes.length && [a.name, a.alias].some(n => n && policy.nameScore(n, { name: w.description, exe: w.exe }) >= 2)) ??
      null
    )
  }

  const tierOfWindow = (w, grant) => policy.tierOf({ exe: w.exe, name: grant?.name, description: w.description, cls: w.class })

  /** The tier the thread has at a window; null when the window's app is not granted. */
  function accessAt(s, w) {
    if (!w) return { tier: null, why: 'Nothing is there.' }
    if (policy.isShellWindow(w)) {
      const explorer = s.apps.find(a => a.exes.includes('explorer.exe'))
      return explorer
        ? { tier: 'click', grant: explorer }
        : { tier: null, why: 'That spot is the Windows desktop or taskbar. Use open_application to start or switch apps, or ask for "File Explorer" with request_access.' }
    }
    if (compactNow && lower(w.path) === lower(process.execPath)) {
      return { tier: null, why: "Void Code's small chat window covers that spot (it stays at the top right and is left out of screenshots). Move or scroll the app so the target is somewhere else." }
    }
    const grant = grantFor(s, w)
    if (!grant) return { tier: null, why: `At that spot is "${label(w)}", which is not granted in this thread. Ask for it with request_access first.` }
    return { tier: tierOfWindow(w, grant), grant }
  }

  function demand(s, w, kind) {
    const access = accessAt(s, w)
    if (!access.tier) fail(access.why, 'not-granted')
    if (!policy.allows(access.tier, kind)) fail(`"${label(w)}" is granted at tier "${access.tier}". ${policy.tierHint(access.tier)}`, 'tier')
    if (w.elevated) fail(`"${label(w)}" runs as administrator; Windows does not let other programs control it. Ask the user to do this step.`, 'elevated')
    return access
  }

  async function resolveApps(names) {
    const [running, installed] = await Promise.all([windows(), installedApps()])
    return names.map(query => {
      let best = null
      for (const w of running) {
        const score = policy.nameScore(query, { name: w.description, exe: w.exe })
        if (score && (!best || score > best.score)) best = { score, name: appName(w), exes: [lower(w.exe)], launch: w.path, icon: w.path, path: w.path, running: true }
      }
      for (const a of installed) {
        const score = policy.nameScore(query, { name: a.name, alias: a.alias, exe: a.exe })
        if (score && (!best || score > best.score)) {
          // A Store app's exe is unknown until it runs; a running window of the same name tells it.
          const window = running.find(w => [a.name, a.alias].some(n => n && policy.nameScore(n, { name: w.description, exe: w.exe }) >= 2))
          // Some Windows parts are Start menu entries without a file ("Explorer"); policy knows which program they are.
          const exe = a.exe ?? window?.exe ?? policy.exeForAppId(a.id)
          best = { score, name: a.name, alias: a.alias, exes: exe ? [lower(exe)] : [], launch: a.launch, icon: a.launch, path: window?.path ?? null, running: Boolean(window) }
        }
      }
      if (!best || best.score < 1) return { query, found: false }
      offer(best.icon)
      const tier = policy.tierOf({ exe: best.exes[0], name: best.name, alias: best.alias })
      return { query, found: true, name: best.name, alias: best.alias ?? null, exes: best.exes, launch: best.launch, icon: best.icon ?? null, path: best.path ?? null, running: best.running, tier, warning: policy.riskOf({ exe: best.exes[0] }) }
    })
  }

  function grant(s, apps, flags) {
    for (const app of apps) {
      if (!app?.found || app.tier === 'deny') continue
      const existing = s.apps.find(a => a.name === app.name)
      if (existing) existing.exes = [...new Set([...existing.exes, ...app.exes])]
      else s.apps.push({ name: app.name, alias: app.alias ?? null, exes: [...app.exes], launch: app.launch ?? null, tier: app.tier })
    }
    if (flags?.clipboardRead) s.clipboardRead = true
    if (flags?.clipboardWrite) s.clipboardWrite = true
    if (flags?.systemKeys) s.systemKeys = true
  }

  // ---- taking and giving back the screen ----

  async function takeover(s) {
    if (!enabled()) fail('Computer use is switched off in Void Code (Settings → Agents → Computer Use).', 'disabled')
    if (!s.apps.length) fail('No app is granted in this thread yet. Call request_access with the apps you need first.', 'not-granted')
    if (holder && holder !== s.thread) fail('Another Void Code thread is using the computer right now. Wait until it is done, or tell the user.', 'busy')
    if (await stoppedStill(s)) fail(STOPPED, 'stopped')
    lastActivity = Date.now()
    if (holder !== s.thread) {
      holder = s.thread
      try {
        await engine.call('arm', { on: true })
      } catch (error) {
        // No engine, or no Esc key: this thread does not have the screen. Otherwise it would block every other
        // thread, and its next try would skip the Esc key, the frame and the watch.
        if (holder === s.thread) holder = null
        throw error
      }
      s.take = ++takes
      // Another thread looked meanwhile, so the engine no longer has what this one saw. And a new turn starts with all.
      if (viewer !== s.thread) forget(s)
      s.whole = true
      // The layout and the pointer to come back to; taken before anything is hidden.
      try {
        baseline = new Map((await windows()).map(w => [w.hwnd, Boolean(w.minimized)]))
      } catch {
        baseline = null
      }
      keepOpen = new Set()
      userPointer = await pointer()
      parked = userPointer
      userMoved = false
      aimed = null
      // "Keep the chat in view": Void Code's window shrinks to the edge (overlay.cjs) instead of being hidden.
      compactNow = compact() === true
      // "Show when sharing the screen": the frame and the small window can be seen in screen sharing (overlay.cjs).
      sharedNow = shared() === true
      shownSince = performance.now()
      broadcast({ type: 'start', compact: compactNow, shared: sharedNow })
      watch()
    }
    // Apps that are not granted step aside, also ones that opened since the last action.
    const ownWindow = w => compactNow && lower(w.path) === lower(process.execPath)
    const up = (await windows()).filter(w => !w.minimized && w.title !== policy.OVERLAY_TITLE)
    ownWindows = sharedNow ? up.filter(ownWindow).map(w => w.hwnd) : []
    const toHide = up.filter(w => !policy.isShellWindow(w) && !grantFor(s, w) && !ownWindow(w)).map(w => w.hwnd)
    exposed = toHide.length > 0 && !engine.can.hideOthers && engine.scope === 'screen'
    if (toHide.length && engine.can.hideOthers) {
      const r = await engine.call('hide', { hwnds: toHide })
      hidden = [...new Set([...hidden, ...(r.hidden ?? [])])]
      saveHidden()
      if (engine.can.settle) await settle(s, SETTLE_HIDE)
      else await pause(HIDE_SETTLE_MS)
    }
  }

  async function release(reason) {
    if (!holder) return
    const thread = holder
    holder = null
    cursor = null
    if (reason === 'escape') session(thread).stoppedAt = Date.now()
    broadcast({ type: 'stop', reason })
    try {
      await tidy(sessions.get(thread))
    } catch {}
    try {
      if (hidden.length) await engine.call('restore', { hwnds: hidden })
    } catch {}
    try {
      // The pointer goes back to where the user had it, unless they moved it after Void Code's last action.
      const now = await pointer()
      if (userPointer && near(now, parked) && !near(now, userPointer)) await engine.call('move', userPointer)
    } catch {}
    baseline = null
    keepOpen = new Set()
    userPointer = parked = aimed = null
    userMoved = false
    hidden = []
    saveHidden()
    try {
      await engine.call('arm', { on: false })
    } catch {}
  }

  /**
   * Windows of granted apps that Void Code opened or brought up go back down (minimised, never closed: nothing
   * unsaved is lost). Windows of other apps are left alone: those are the user's, also ones they opened meanwhile.
   */
  async function tidy(s) {
    if (!baseline || !s || !engine.can.hideOthers) return
    const own = w => lower(w.path) === lower(process.execPath)
    const up = (await windows()).filter(w => {
      if (w.minimized || w.title === policy.OVERLAY_TITLE || policy.isShellWindow(w) || own(w) || hidden.includes(w.hwnd)) return false
      const app = grantFor(s, w)
      if (!app || keepOpen.has(app.name)) return false
      return !baseline.has(w.hwnd) || baseline.get(w.hwnd) === true
    })
    if (up.length) await engine.call('minimize', { hwnds: up.map(w => w.hwnd) })
  }

  /** Fails when the thread lost the screen meanwhile (Esc, or it was handed back): its input must not go on. */
  function stillHolding(s) {
    // The user stopped the agent, not with Esc: what it had asked for before does not go on without it.
    if (s.ended?.()) fail('The agent was stopped, so this did not go on.', 'handed-back')
    if (holder === s.thread) return
    fail(s.stoppedAt ? STOPPED : 'The computer was handed back before this action finished. Take a screenshot to see where things stand.', s.stoppedAt ? 'stopped' : 'handed-back')
  }

  const stoppedByUser = error => /stopped by the user \(Esc\)/.test(String(error?.message ?? ''))

  /**
   * Input that takes a while (typing, held keys, drags). Esc ends it in the engine at its next step; whatever the
   * engine answers, a thread that no longer has the screen is told it was stopped.
   */
  async function input(s, cmd, args, timeoutMs) {
    stillHolding(s)
    let result
    let error = null
    try {
      result = await engine.call(cmd, args, timeoutMs)
    } catch (e) {
      error = e
    }
    if (s.stoppedAt && holder !== s.thread) fail(STOPPED, 'stopped')
    // The engine's answer can overtake its own "escape" event: its stop error tells the same.
    if (stoppedByUser(error)) fail(STOPPED, 'stopped')
    if (error) throw error
    stillHolding(s)
    return result
  }

  const lostScreen = error => error?.kind === 'stopped' || error?.kind === 'handed-back'

  /** Waits until the screen is quiet. True: something still moves. Esc ends it; any other failure never fails the action. */
  async function settle(s, how = SETTLE) {
    stillHolding(s)
    const from = performance.now()
    try {
      const v = await view(s)
      const marks = sharedNow ? { ignore: ownMarks({ display: v.screen, cursor, sinceMs: from - shownSince }), ignoreWindows: ownWindows } : {}
      const r = await input(s, 'settle', { ...shown(v), ...how, ...marks }, how.timeoutMs + 10_000)
      return r.settled === false
    } catch (error) {
      if (lostScreen(error)) throw error
      return false
    } finally {
      const meter = meters.getStore()
      if (meter) meter.settleMs += performance.now() - from
    }
  }

  // ---- coordinates ----

  function toScreen(s, coordinate, name = 'coordinate', shot = s.shot) {
    if (!shot) fail('Take a screenshot first and look at it; coordinates refer to the last screenshot.', 'input')
    if (!Array.isArray(coordinate) || coordinate.length !== 2 || !coordinate.every(Number.isFinite)) fail(`${name} must be [x, y] in pixels of the last screenshot.`, 'input')
    const [x, y] = coordinate
    if (x < 0 || y < 0 || x >= shot.w || y >= shot.h) fail(`${name} [${x}, ${y}] is outside the last screenshot (${shot.w}×${shot.h}).`, 'input')
    return { x: shot.x + Math.min(shot.sw - 1, Math.round((x * shot.sw) / shot.w)), y: shot.y + Math.min(shot.sh - 1, Math.round((y * shot.sh) / shot.h)) }
  }

  function fromScreen(s, p) {
    const shot = s.shot
    if (!shot) return [p.x, p.y]
    return [Math.round(((p.x - shot.x) * shot.w) / shot.sw), Math.round(((p.y - shot.y) * shot.h) / shot.sh)]
  }

  async function windowAt(p) {
    return (await engine.call('at', { x: p.x, y: p.y })).window
  }

  /** The spot looks as in the last screenshot the model saw. must: not knowing how it looked is a no too. */
  async function unchanged(s, p, must = false) {
    const unsure = 'The app does not say what is at that spot, and the last screenshot does not show it as it is now. Look at a new screenshot and click by coordinate.'
    if (must && !s.shot) fail(unsure, 'target')
    const r = await engine.call('patch', { x: p.x, y: p.y, ...shown(s.shot), ...(s.seen ? { seen: s.seen } : {}) })
    if (must && !(r.known === true && r.same === true)) fail(unsure, 'target')
    // An engine that keeps what the model has seen knows every spot of it.
    if (!r.known && engine.can.settle) fail('That spot is on no screenshot you have seen. Take a new screenshot and look at it before clicking.', 'screen-changed')
    if (r.known && !r.same) fail('The screen changed at that spot since the last screenshot. Take a new screenshot and look again before clicking.', 'screen-changed')
  }

  // ---- tools ----

  const text = t => ({ type: 'text', text: t })

  /** The part of the screen a picture stands for, as the engine takes it (contract: engine/client.mjs). */
  const shown = view => (view.hwnd ? { display: view.display, hwnd: view.hwnd } : { display: view.display })

  /** What the thread sees: its display, or one window of a granted app when the engine shows only windows. */
  async function view(s) {
    const screens = (await engine.call('screens')).screens
    const d = screens[s.display] ?? screens[0]
    if (engine.scope !== 'window') return { display: d.index, screen: d, w: d.w, h: d.h, title: `Display ${d.index + 1} of ${screens.length}`, note: ' Apps that are not granted are hidden.' }
    const usable = w => w && !w.minimized && w.title !== policy.OVERLAY_TITLE && !policy.isShellWindow(w) && grantFor(s, w)
    const front = (await engine.call('foreground')).window
    const w = usable(front) ? front : (await windows()).find(usable)
    if (!w) fail('No window of a granted app is open. Use open_application first.', 'not-granted')
    return { display: d.index, screen: d, hwnd: w.hwnd, w: w.w, h: w.h, title: `The window of ${label(w)}`, note: '' }
  }

  function demandUnexposed() {
    if (exposed) fail('Apps that are not granted are on the screen and cannot be hidden on this computer. Ask the user to close or minimise them, or ask for them with request_access.', 'not-granted')
  }

  /** An image for the model. size: its { width, height }, for the measurements. */
  function picture(data, size) {
    const meter = meters.getStore()
    if (meter) meter.pixels += size.width * size.height
    return { type: 'image', data, mimeType: 'image/jpeg' }
  }

  /** Nothing the thread saw is good for a click or a comparison any more. */
  function forget(s) {
    s.shot = s.later = s.sending = s.list = s.sendingList = null
    s.seen = 0
    s.whole = true
  }

  /** The newest picture the thread has been given; all of one display have the same coordinates. */
  const newest = s => s.later?.shot ?? s.shot

  const sameFrame = (shot, v, size) => Boolean(shot) && shot.display === v.display && shot.hwnd === v.hwnd && shot.sw === v.w && shot.sh === v.h && shot.w === size.width && shot.h === size.height

  /**
   * A picture of what the thread sees. Coordinates mean it, and clicks are checked against it, once the model has seen
   * it (noteSeen). With `changes` only the parts that differ from what the model has been given, when they are small.
   * wanted: the model asked for it. Returns { images, what, shot, part }.
   */
  async function capture(s, { wanted = false, changes = false } = {}) {
    await takeover(s)
    demandUnexposed()
    const v = await view(s)
    const size = policy.screenshotSize(v.w, v.h)
    // Void Code's own marks, when pictures show them, never stand still.
    const compare = changes && engine.can.settle && !s.whole && !sharedNow && s.parts < PARTS.inARow && sameFrame(newest(s), v, size)
    const number = engine.can.settle ? ++pictures : 0
    // Until this one has reached the model, it is not sure what the model has (delivered).
    s.whole = true
    viewer = s.thread
    const how = { ...size, quality: 75 }
    // No effect on screen for a screenshot: to the user, Void Code simply sees the screen live.
    const cap = await engine.call('capture', { ...shown(v), ...how, ...(s.seen ? { seen: s.seen } : {}), ...(number ? { hold: number } : {}), ...(compare ? { changes: true, ...(s.later ? { after: s.later.number } : {}) } : {}) })
    const shot = { ...shown(v), x: cap.x, y: cap.y, sw: cap.screenWidth, sh: cap.screenHeight, w: cap.width, h: cap.height }
    const parts = Array.isArray(cap.changed) ? partsOf(cap.changed, shot) : null
    s.sending = { part: parts !== null }
    if (parts && !parts.length) return { images: [], what: partsText(parts, shot), shot, part: true }
    let images
    if (cap.changed) {
      const given = await engine.call('give', { ...shown(v), ...how, hold: number, ...(parts ? { parts: parts.map(p => givenPart(p, shot)) } : {}) })
      images = given.pictures.map((data, i) => picture(data, parts ? { width: parts[i].x1 - parts[i].x0, height: parts[i].y1 - parts[i].y0 } : size))
    } else images = [picture(cap.data, size)]
    // The first one asked for counts for the next call already: there is no other the model could mean.
    s.later = { number, shot, takenAt: performance.now(), first: wanted && (!s.shot || !number) }
    if (parts) return { images, what: partsText(parts, shot), shot, part: true }
    // Said once per thread: the first screenshot that shows the marks names them, later ones need not.
    const marks = sharedNow && !s.toldMarks ? OWN_MARKS : ''
    if (marks) s.toldMarks = true
    return { images, what: `${v.title}, ${cap.width}×${cap.height}.${v.note}${marks}`, shot, part: false }
  }
  let pictures = 0

  async function screenshot(s) {
    const { images, what } = await capture(s, { wanted: true })
    return [...images, text(what)]
  }

  /**
   * The end of a call: did its result reach the model? Only then its picture and its list are something the model has.
   * failed: the result is an error, which takes no picture; its list then only counts when it is in the text.
   */
  function delivered(s, { failed = false, listed = !failed, lost = false } = {}) {
    if (lost) s.laterRefs.clear()
    if (s.sending) {
      if (failed || lost) s.later = null
      else {
        s.whole = false
        s.parts = s.sending.part ? s.parts + 1 : 0
      }
    }
    if (s.sendingList) s.list = listed && !lost ? s.sendingList : null
    s.sending = s.sendingList = null
  }

  /**
   * The picture an earlier result brought is the one the model means now, unless this call came right on the heels of the
   * last result (or before it): then it belongs to the same answer of the model, which knew only the picture before.
   */
  function noteSeen(s, arrived) {
    const since = arrived - s.answeredAt
    if (since >= sameAnswerMs && arrived >= s.laterRefsAt) {
      for (const [ref, element] of s.laterRefs) {
        s.refs.delete(ref) // to the end: the oldest go first
        s.refs.set(ref, element)
      }
      s.laterRefs.clear()
      for (const ref of s.refs.keys()) {
        if (s.refs.size <= MOST_REFS) break
        s.refs.delete(ref)
      }
    }
    if (!s.later || since < (s.later.first ? 0 : sameAnswerMs) || arrived < s.later.takenAt) return
    s.shot = s.later.shot
    s.seen = s.later.number
    s.later = null
  }

  /** The result of an action together with the new state, so the model need not ask for it. */
  async function withPicture(s, content, moving = false, look = 'auto') {
    const still = moving ? ' Something on the screen is still moving.' : ''
    const lines = error => {
      if (lostScreen(error)) throw error
      return `No list of buttons and fields: ${error?.message ?? error}`
    }
    try {
      stillHolding(s)
      if (look === 'elements' && engine.can.elements) {
        await takeover(s)
        return [...content, text(`${await list(s, { shot: newest(s) })}${still && `\n${still.trim()}`}`)]
      }
      const { images, what, shot, part } = await capture(s, { changes: look === 'auto' })
      stillHolding(s)
      const elements = look === 'auto' && engine.can.elements ? [text(await list(s, { shot, changes: part }).catch(lines))] : []
      return [...images, ...content, text(`${part ? '' : 'New screenshot: '}${what}${still}`), ...elements]
    } catch (error) {
      s.later = s.sending = null
      s.whole = true
      if (lostScreen(error)) throw error
      // The action itself is done; as an error the model would do it again.
      return [...content, text(`No new screenshot: ${error?.message ?? error} Take a screenshot before you go on.`)]
    }
  }

  const settleAfter = name => (name === 'open_application' ? SETTLE_APP_START : SETTLE)

  /** One tool call: the tool, and after an action the quiet screen and its picture (batches do that themselves). */
  async function perform(s, name, a) {
    let content
    try {
      content = await tools[name](s, a)
    } catch (error) {
      if (!(error instanceof ToolError) || lostScreen(error)) throw error
      if (error.done) {
        // As an error the model would do it again.
        meters.getStore().stopped = error.kind
        content = [text(`${error.done}\nBut: ${error.message}`)]
      } else {
        if (DOUBTS.has(error.kind) && engine.can.elements && holder === s.thread) await addList(s, error)
        throw error
      }
    }
    if (!engine.can.settle) return content
    if (ACTS.has(name)) return withPicture(s, content, await settle(s, settleAfter(name)))
    return (name === 'wait' || name === 'wait_for') && holder === s.thread ? withPicture(s, content) : content
  }

  /** A refusal brings the new state along, as text: with a picture Claude's API does not take a result that is an error. */
  async function addList(s, error) {
    const room = LIST.text - error.message.length - 1
    if (room < 500) return
    const state = await list(s, { shot: newest(s), room }).catch(e => {
      if (lostScreen(e)) throw e
      return ''
    })
    if (state) Object.assign(error, { message: `${error.message}\n${state}`, listed: true })
  }

  // ---- buttons and fields ----

  /** The windows whose elements the thread may see and use: those of its granted apps. */
  async function ownWindowsOf(s) {
    if (engine.scope === 'window') return [(await view(s)).hwnd]
    const usable = w => w && !w.minimized && w.title !== policy.OVERLAY_TITLE && !policy.isShellWindow(w) && grantFor(s, w)
    const open = (await windows()).filter(usable)
    if (!open.length) open.push(...[(await engine.call('foreground')).window].filter(usable)) // a dialog alone
    if (!open.length) fail('No window of a granted app is open. Use open_application first.', 'not-granted')
    if (open.some(w => policy.namesPartsLate(w) && !asked.has(w.hwnd))) {
      // Asking is what makes them build their list.
      await input(s, 'elements', { hwnds: open.map(w => w.hwnd), max: 1 })
      await pause(LATE_MS)
    }
    for (const w of open) asked.add(w.hwnd)
    return open.map(w => w.hwnd)
  }

  /**
   * Asks about the elements of the thread's windows. An app may first have to load what describes it, which takes longer than
   * an answer may (Explorer): when a new window leaves a doubt, it is asked once more, and again while it names next to nothing.
   */
  async function askWindows(s, cmd, args, doubtful) {
    const before = new Set(asked)
    const hwnds = await ownWindowsOf(s)
    let answer = await input(s, cmd, { ...args, hwnds })
    if (hwnds.every(hwnd => before.has(hwnd))) return answer
    for (const until = performance.now() + LOADS_MS; doubtful(answer); ) {
      await pause(LATE_MS)
      answer = await input(s, cmd, { ...args, hwnds })
      if (!(answer.elements?.length < FEW) || performance.now() >= until) break
    }
    return answer
  }

  /** element => where it is in a picture, [x, y]; null when it is not on it. */
  const placeIn = shot => e => {
    if (!shot || !Number.isFinite(e?.x) || !Number.isFinite(e?.w)) return null
    const [x, y] = [e.x + Math.floor(e.w / 2) - shot.x, e.y + Math.floor(e.h / 2) - shot.y]
    return x >= 0 && y >= 0 && x < shot.sw && y < shot.sh ? [Math.floor((x * shot.w) / shot.sw), Math.floor((y * shot.h) / shot.sh)] : null
  }

  /** The model gets to read these: from its next answer on, their numbers mean what they are now. */
  function showed(s, elements) {
    for (const e of elements) if (e?.ref) s.laterRefs.set(e.ref, { role: e.role, name: e.name })
    s.laterRefsAt = performance.now()
  }

  /** The list of buttons and fields as text. shot: the picture its places are for; changes: only what is new, if possible. */
  async function list(s, { shot, find = '', room, changes = false }) {
    demandUnexposed()
    const known = changes ? s.list : null
    if (!find) s.list = null // until this one has reached the model (delivered)
    const answer = await askWindows(s, 'elements', { max: LIST.read, ...(find ? { find, labels: true } : {}) }, a => a.complete === false)
    const names = new Map((await windows()).map(w => [w.hwnd, label(w)]))
    const how = { place: placeIn(shot), windowName: hwnd => names.get(hwnd) ?? null }
    const news = changedList(known, answer, how)
    const { text: lines, shown: read } = news ?? listText(answer, { ...how, find, room })
    showed(s, read)
    if (!find) s.sendingList = news?.known ?? knownList(answer.elements ?? [], read, how.place)
    return lines
  }

  /** What has the keyboard, or null when the app does not say. silent: for an app that does not answer at all, too. */
  async function focused(s, silent = null) {
    if (!engine.can.elements) return null
    try {
      const answer = await input(s, 'locate', { focused: true })
      return answer.found === true ? answer : answer.reason === 'silent' ? silent : null
    } catch (error) {
      if (lostScreen(error)) throw error
      return null
    }
  }

  /**
   * The same before something is typed. An app that is busy keeps the keys for later and may have moved on to a password
   * field by then: it is asked again, and as long as it does not answer nothing is typed (BUSY).
   */
  async function focusedNow(s) {
    for (const until = performance.now() + ANSWERS_MS; ; await pause(POLL_MS)) {
      const f = await focused(s, BUSY)
      if (f !== BUSY || performance.now() >= until) return f
    }
  }
  const BUSY = Object.freeze({ busy: true })
  const NO_ANSWER = 'The app does not answer, so it is not known where the text would go. Wait until it does.'

  /** Before anything is typed: never into a password field. Returns what has the keyboard, null when that is unknown. */
  async function demandFocus(s, { presses = false } = {}) {
    const f = await focusedNow(s)
    if (f === BUSY) fail(NO_ANSWER, 'target')
    if (f && has(f, 'password')) fail('The keyboard is in a password field. Void Code never types there: ask the user to do this step.', 'password')
    if (presses && s.batch && f && policy.isSensitive(f)) refuseSensitive(f)
    return f
  }

  function refuseSensitive(e) {
    fail(`"${plain(e.name)}" can delete, send, pay or publish something, so a batch stops before it. If the user asked for exactly this, do this one step on its own, without a batch.`, 'sensitive')
  }

  /**
   * A batch does not press such a button by its place either, as far as the app says what is there. of: the element that is
   * meant; when it is another one (a row with a "Delete" in it), nobody meant that button.
   */
  async function demandHarmless(s, p, of = null) {
    if ((!s.batch && !of) || !engine.can.elements) return
    let there = null
    try {
      there = await input(s, 'locate', { x: p.x, y: p.y })
    } catch (error) {
      if (lostScreen(error)) throw error
    }
    if (there?.found !== true || !policy.isSensitive(there)) return
    if (s.batch) refuseSensitive(there)
    fail(`Where a click on "${plain(of.name)}" would go is ${there.role} "${plain(there.name)}". Click another part of it by coordinate, or that button by its own name.`, 'target')
  }

  /** An app can take a moment longer than an answer may, once: it is asked a second time, and one that hangs says so at once. */
  async function askTwice(ask) {
    const answer = await ask()
    if (answer.reason !== 'silent') return answer
    await pause(LATE_MS)
    return ask()
  }

  /**
   * The element a target means, ready to be clicked at `p`. Anything but a clear yes is a refusal. In a batch a name may
   * take a moment to appear, because the action before it opens the window it is in.
   */
  async function locate(s, target) {
    if (!engine.can.elements) fail('Buttons and fields have no names on this computer: use coordinate.', 'input')
    const refused = answer => {
      showed(s, [...(answer.candidates ?? []).slice(0, 10), ...(answer.reason === 'changed' ? [answer] : [])])
      fail(refusal(target, answer, placeIn(s.shot)), 'target')
    }
    // Numbers of one thread mean nothing in another, and only what the model has read under a number is meant by it.
    const known = target.ref ? s.refs.get(target.ref) : null
    if (target.ref && !known) refused({ reason: 'unknown' })
    const until = performance.now() + (s.batch?.acted ? APPEARS_MS : 0)
    for (;;) {
      const answer = await askTwice(() =>
        target.ref
          ? input(s, 'locate', { ref: target.ref })
          : askWindows(s, 'locate', { name: target.name, ...(target.role ? { role: target.role } : {}) }, a => a.complete === false || a.silent?.length > 0))
      if (known && answer.role && !sameAs(known, answer)) refused({ ...answer, reason: 'changed' })
      const p = answer.found === true ? pointOf(answer) : null
      if (p) return { ...answer, p }
      if (!['missing', 'moving', 'disabled', 'gone'].includes(answer.reason) || (target.ref && answer.reason === 'gone') || performance.now() >= until) refused(answer.found === true ? {} : answer)
      await pause(POLL_MS)
    }
  }

  /** The same element again, by its number, which cannot mean another one; refused when it is not as it was. */
  async function onceMore(s, target, e) {
    const again = await askTwice(() => input(s, 'locate', e.ref ? { ref: e.ref } : { name: e.name, role: e.role, hwnds: [e.hwnd] }))
    const p = pointOf(again)
    if (!p || !sameAs(e, again)) fail(refusal(target, again.found === true ? { reason: 'changed' } : again, placeIn(s.shot)), 'target')
    if (e.confirmed === true && again.confirmed !== true) fail(refusal(target, {}), 'target')
    return { ...again, p }
  }

  /**
   * The spot an action goes to, allowed and checked. kind: what it needs there (policy.NEEDS); sure: the spot has to look
   * as in the last screenshot; also: more kinds that are needed there; glide: shows the action; found: the target, when it
   * was looked for already.
   */
  async function aim(s, a, kind, { sure = false, presses = false, also = [], glide = async () => {}, found = null } = {}) {
    const goal = aimOf(a)
    if (goal.error) fail(goal.error, 'input')
    const demandAt = async p => {
      const w = await windowAt(p)
      for (const needed of [kind, ...also]) demand(s, w, needed)
      return w
    }
    if (!goal.target) {
      const p = toScreen(s, goal.coordinate)
      let window = null
      const check = async look => {
        window = await demandAt(p)
        if (presses) await demandHarmless(s, p)
        if (sure && look) await unchanged(s, p)
      }
      await check(true)
      await glide(p)
      // The cursor took its time to get there. Where pictures show it, it is in the way of another look.
      if (overlays.size) await check(!sharedNow)
      return { p, said: `at [${goal.coordinate.join(', ')}]`, element: null, window }
    }
    const e = found ?? (await locate(s, goal.target))
    const inFront = w => {
      if (w?.hwnd !== e.hwnd) fail(refusal(goal.target, { reason: 'covered' }), 'target')
    }
    inFront(await demandAt(e.p))
    if (presses && s.batch && policy.isSensitive(e)) refuseSensitive(e)
    if (presses && !SINGLE.has(e.role) && !policy.isSensitive(e)) await demandHarmless(s, e.p, e)
    // The app does not say what is at the point: then the spot has to look as the model saw it.
    if (e.confirmed !== true) await unchanged(s, e.p, true)
    if (overlays.size) {
      await glide(e.p)
      // The cursor took its time to get there.
      const { p } = await onceMore(s, goal.target, e)
      if (!near(p, e.p)) fail(refusal(goal.target, { reason: 'moving' }), 'target')
      inFront(await demandAt(p))
      if (e.confirmed !== true && !sharedNow) await unchanged(s, p, true)
    }
    return { p: e.p, window: e, said: `on ${[e.ref, e.role, `"${plain(e.name)}"`].filter(Boolean).join(' ')}`, element: e }
  }

  // Nothing else to press is inside of these.
  const SINGLE = new Set(['button', 'checkbox', 'radio', 'link', 'textbox', 'slider', 'spinbutton'])
  const MOUSE = { left_click: ['left', 1], double_click: ['left', 2], triple_click: ['left', 3], right_click: ['right', 1], middle_click: ['middle', 1] }

  /** Keys to hold during a click or while scrolling. Any other key would be typed, past all that holds for typing. */
  function heldKeys(s, a) {
    const held = typeof a.text === 'string' ? a.text.trim() : ''
    if (!held) return ''
    if (!policy.onlyModifiers(held)) fail('text names keys to hold: only ctrl, shift, alt and win. Use key or type for others.', 'input')
    if (policy.isSystemCombo(`${held}+a`) && !s.systemKeys) fail(`Holding ${held} needs the system-keys grant (request_access with systemKeyCombos).`, 'not-granted')
    return held
  }

  async function click(s, name, a) {
    await takeover(s)
    const [button, count] = MOUSE[name]
    const modifiers = heldKeys(s, a)
    const kind = button === 'left' && !modifiers ? 'click' : 'click-other'
    const { said, made } = await press(s, name, a, kind, { button, count, modifiers })
    const short = made < count ? `; only ${made} of its ${count} presses was made, because the user pressed a button in between or something else came up there` : ''
    return [text(`${name.replace('_', ' ')} ${said}${short}`)]
  }

  /** One checked click with the real mouse; also: what else has to be allowed there. */
  async function press(s, name, a, kind, { button, count, modifiers }, also = [], found = null) {
    for (let tries = 1; ; tries++) {
      const spot = await aim(s, a, kind, { sure: true, presses: true, also, found, glide: p => show(name, p) })
      const { p } = spot
      await notePointer()
      stillHolding(s)
      const { pressed, reason, made } = await pointAt(s, 'click', p, { button, count, modifiers, ...(spot.window?.hwnd ? { hwnd: spot.window.hwnd } : {}) })
      if (pressed !== false) return { ...spot, made }
      // The app was busy for a while, or the user pressed something first: what is there may be another now, so all of it
      // is checked again.
      if ((reason === 'late' && tries < 3) || (reason === 'user' && tries < 5)) found = spot.element && (await onceMore(s, aimOf(a).target, spot.element))
      else fail(NOT_PRESSED[reason] ?? NOT_PRESSED.window, 'screen-changed')
    }
  }
  const BUSY_CLICK = 'The app is busy and would take the click later, so nothing was pressed. Wait until it answers.'
  const NOT_PRESSED = {
    window: 'Another window came up at that spot, so nothing was pressed. Look again before clicking.',
    busy: BUSY_CLICK,
    late: BUSY_CLICK,
    user: 'The user is pressing a mouse button right now, so nothing was pressed. Wait a moment, then try again.',
    moved: 'Something keeps moving the mouse away while the click is made, so nothing was pressed. Try it once more.',
  }

  /**
   * Types, and never goes on into a password field: a tab or a line break can lead to another field, so what has the
   * keyboard is asked again after each, until that key left it the same twice (a text of many lines, an editor's tabs).
   */
  async function typeChecked(s, whole, at) {
    const parts = engine.can.elements ? (whole.match(/[^\t\n]*(?:\t+|\n+)|[^\t\n]+/g) ?? []) : [whole]
    const stayed = { tab: 0, line: 0 }
    let before = 'line'
    let typed = 0
    for (const part of parts) {
      if (typed && stayed[before] < 2) {
        // The app may take a moment to follow the key; asked too early it still names the field before.
        let now
        for (const until = performance.now() + LEAVES_MS; ; ) {
          await pause(30)
          now = await focusedNow(s)
          if (!now || now.ref !== at?.ref || performance.now() >= until) break
        }
        if (now === BUSY) failAfter(`typed ${typed} of ${whole.length} characters`, NO_ANSWER, 'target')
        if (now && has(now, 'password')) failAfter(`typed ${typed} of ${whole.length} characters`, 'The keyboard moved to a password field, so the rest was not typed. Void Code never types there: ask the user to do this step.', 'password')
        // A space or a line break would press the button the tab led to.
        if (now && s.batch && /[\n ]/.test(part) && policy.isSensitive(now)) failAfter(`typed ${typed} of ${whole.length} characters`, `The keyboard moved to "${plain(now.name)}", which can delete, send, pay or publish something, so the rest was not typed.`, 'sensitive')
        stayed[before] = (now?.ref ?? null) === (at?.ref ?? null) ? stayed[before] + 1 : 0
        at = now
      }
      await input(s, 'type', { text: part }, 120_000)
      typed += part.length
      before = part.includes('\t') ? 'tab' : 'line'
    }
  }

  async function keysTarget(s) {
    const w = (await engine.call('foreground')).window
    if (!w || policy.isShellWindow(w)) fail('No granted app is in front. Use open_application, or click into the app first.', 'not-granted')
    demand(s, w, 'keys')
    return w
  }

  /** Single keys can write and press too. Others (Ctrl+S, Tab, arrows) need no question. */
  async function demandKeys(s, combo) {
    // What has the keyboard is asked before: a key that leads elsewhere first would make that worth nothing.
    if (policy.leadsAndPresses(combo)) fail('Press Tab on its own, then the other key.', 'input')
    const presses = policy.pressesFocused(combo)
    if (policy.entersText(combo) || (presses && s.batch)) await demandFocus(s, { presses })
  }

  async function demandClipboard() {
    await engine.start()
    if (!engine.can.clipboard) fail('The clipboard cannot be used on this computer.')
  }

  const tools = {
    async screenshot(s) {
      return screenshot(s)
    },

    async read_screen(s, a) {
      await takeover(s)
      const find = typeof a.find === 'string' ? a.find.trim().slice(0, 200) : ''
      const seen = a.picture !== false || !engine.can.elements ? await capture(s, { wanted: true }) : null
      const lines = engine.can.elements ? await list(s, { shot: seen?.shot ?? newest(s), find }) : 'Buttons and fields have no names on this computer: use the picture and coordinate.'
      return [...(seen ? [...seen.images, text(seen.what)] : []), text(lines)]
    },

    async wait_for(s, a) {
      await takeover(s)
      if (!engine.can.elements) fail('Buttons and fields have no names on this computer: use wait and a screenshot.', 'input')
      const target = parseTarget({ name: a.name, role: a.role }) ?? fail('name is required.', 'input')
      const gone = a.gone === true
      const seconds = Math.max(0, Math.min(30, Number(a.timeout ?? 10) || 0))
      const what = `${target.role ? `${plain(target.role)} ` : ''}"${plain(target.name)}"`
      const from = performance.now()
      let answer
      for (;;) {
        stillHolding(s)
        lastActivity = Date.now()
        const hwnds = await ownWindowsOf(s).catch(error => {
          // While one window closes and the next opens there can be none.
          if (error.kind === 'not-granted') return []
          throw error
        })
        const ask = role => (hwnds.length ? input(s, 'locate', { name: target.name, ...(role ? { role } : {}), hwnds }) : { found: false, reason: 'missing', complete: false })
        answer = await ask(target.role)
        // Without a role plain text counts too ("Saved").
        if (answer.reason === 'missing' && !target.role && hwnds.length) {
          const asText = await ask('text')
          if (asText.reason !== 'missing') answer = asText
        }
        const unread = answer.complete === false || answer.silent?.length > 0
        if (gone ? answer.reason === 'missing' && !unread : answer.found === true || answer.reason === 'several' || answer.reason === 'unsure') break
        const over = performance.now() - from >= seconds * 1000
        if (over && gone && !hwnds.length) break // no window of these apps is left
        if (over) fail(gone ? `${what} is still there after ${seconds}s.` : `${what} did not appear within ${seconds}s. ${refusal(target, answer, placeIn(s.shot))}`, 'timeout')
        await pause(Math.min(POLL_MS * 1.5, Math.max(1, seconds * 1000 - (performance.now() - from))), 'waitMs')
      }
      if (!gone) showed(s, answer.ref ? [answer] : (answer.candidates ?? []))
      return [text(`${what} is ${gone ? 'gone' : 'there'} (after ${((performance.now() - from) / 1000).toFixed(1)}s)`)]
    },

    async zoom(s, a) {
      await takeover(s)
      demandUnexposed()
      const r = a.region
      if (!Array.isArray(r) || r.length !== 4) fail('region must be [x0, y0, x1, y1] in pixels of the last screenshot.', 'input')
      // Only a look: right after the first screenshot is fine too.
      const shot = s.shot ?? newest(s)
      const p0 = toScreen(s, [Math.min(r[0], r[2]), Math.min(r[1], r[3])], 'region', shot)
      const p1 = toScreen(s, [Math.min(Math.max(r[0], r[2]), shot.w - 1), Math.min(Math.max(r[1], r[3]), shot.h - 1)], 'region', shot)
      const w = Math.max(1, p1.x - p0.x)
      const h = Math.max(1, p1.y - p0.y)
      const size = policy.screenshotSize(w, h)
      await show('zoom', { x: Math.round((p0.x + p1.x) / 2), y: Math.round((p0.y + p1.y) / 2) })
      const z = await engine.call('zoom', { ...shown(shot), x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y, width: size.width, height: size.height })
      return [picture(z.data, z), text(`Region [${r.join(', ')}] of the last screenshot, ${z.width}×${z.height}. Coordinates for clicks still refer to the full screenshot.`)]
    },

    left_click: (s, a) => click(s, 'left_click', a),
    double_click: (s, a) => click(s, 'double_click', a),
    triple_click: (s, a) => click(s, 'triple_click', a),
    right_click: (s, a) => click(s, 'right_click', a),
    middle_click: (s, a) => click(s, 'middle_click', a),

    async mouse_move(s, a) {
      await takeover(s)
      const { p, said } = await aim(s, a, 'move', { glide: at => show('move', at) })
      await notePointer()
      stillHolding(s)
      await engine.call('move', p)
      // Pointing is what was asked for: the pointer stays, so hover menus and tooltips can be seen.
      parked = aimed = point(p)
      return [text(`pointer ${said}`)]
    },

    async left_click_drag(s, a) {
      await takeover(s)
      const from = toScreen(s, a.start_coordinate, 'start_coordinate')
      const to = toScreen(s, a.coordinate)
      demand(s, await windowAt(from), 'drag')
      demand(s, await windowAt(to), 'drag')
      // Pressed and let go at one spot is a click.
      await demandHarmless(s, from)
      await unchanged(s, from)
      await show('drag', from, { x2: to.x, y2: to.y })
      await notePointer()
      await input(s, 'drag', { fromX: from.x, fromY: from.y, toX: to.x, toY: to.y })
      await afterPointer(to)
      cursor = to
      return [text(`dragged from [${a.start_coordinate.join(', ')}] to [${a.coordinate.join(', ')}]`)]
    },

    async left_mouse_down(s) {
      await takeover(s)
      const c = await pointerThere()
      demand(s, await windowAt(c), 'press')
      await demandHarmless(s, c)
      await show('down', c)
      await input(s, 'button', { button: 'left', action: 'down' })
      parked = point(c)
      return [text('left button down')]
    },

    async left_mouse_up(s) {
      await takeover(s)
      const c = await pointerThere()
      demand(s, await windowAt(c), 'press')
      await show('up', c)
      await engine.call('button', { button: 'left', action: 'up' })
      parked = point(c)
      return [text('left button up')]
    },

    async scroll(s, a) {
      await takeover(s)
      const direction = a.scroll_direction
      if (!['up', 'down', 'left', 'right'].includes(direction)) fail('scroll_direction must be up, down, left or right.', 'input')
      const amount = Math.max(1, Math.min(50, Math.round(Number(a.scroll_amount ?? 3)) || 3))
      const modifiers = heldKeys(s, a)
      const { p, said } = await aim(s, a, modifiers ? 'click-other' : 'scroll', { glide: at => show('scroll', at, { direction }) })
      await notePointer()
      stillHolding(s)
      await pointAt(s, 'scroll', p, { direction, amount, modifiers })
      return [text(`scrolled ${direction} ${amount} ${said}`)]
    },

    async type(s, a) {
      await takeover(s)
      const clear = a.clear === true
      if (typeof a.text !== 'string' || (!a.text && !clear)) fail('text is required.', 'input')
      if (a.coordinate !== undefined && a.coordinate !== null) fail('type takes a target, not a coordinate: click there first.', 'input')
      let field = null
      let at = null
      const done = []
      const stop = (message, kind) => (done.length ? failAfter(done.join(', '), message, kind) : fail(message, kind))
      if (a.target !== undefined && a.target !== null) {
        const goal = parseTarget(a.target) ?? fail(aimOf(a).error, 'input')
        const e = await locate(s, goal)
        if (has(e, 'password')) fail(`"${plain(e.name)}" is a password field. Void Code never types there: ask the user to do this step.`, 'password')
        // A button would be pressed by the click that is meant to put the cursor into it.
        if (!FIELDS.has(e.role)) fail(`"${plain(e.name)}" is no text field (${plain(e.role)}). Click where the text goes, then use type without target.`, 'target')
        const spot = await press(s, 'left_click', { target: a.target }, 'click', { button: 'left', count: 1, modifiers: '' }, ['keys'], e)
        done.push(`clicked ${spot.said}`)
        field = spot.element
        for (const until = performance.now() + FOCUS_MS; ; await pause(POLL_MS / 2)) {
          at = await focused(s)
          if (sameField(field, at) || performance.now() >= until) break
        }
        if (at && has(at, 'password')) stop('The keyboard is in a password field, so nothing was typed. Void Code never types there: ask the user to do this step.', 'password')
        if (!sameField(field, at)) stop(`The keyboard is not in it${at ? ` but in ${at.role} "${plain(at.name)}"` : ', as far as the app says'}, so nothing was typed.`, 'target')
      }
      await keysTarget(s).catch(error => stop(error.message, error.kind))
      if (!field) at = await demandFocus(s, { presses: /[\n ]/.test(a.text) })
      if (clear) {
        if (!at || !FIELDS.has(at.role)) stop('clear needs a text field that has the keyboard: name it with target.', 'target')
        await input(s, 'key', { combo: 'ctrl+a', repeat: 1 })
        if (!a.text) await input(s, 'key', { combo: 'Delete', repeat: 1 })
        done.push('cleared the field')
      }
      if (a.text) {
        await show('type', cursor, { text: a.text.slice(0, 40) })
        await typeChecked(s, a.text, at)
        done.push(`typed ${a.text.length} characters`)
      }
      const said = done.join(', ')
      const read = field ?? (clear ? at : null)
      if (!read?.ref) return [text(said)]
      let now, outcome
      for (const until = performance.now() + READ_MS; ; await pause(POLL_MS)) {
        now = await input(s, 'locate', { ref: read.ref, value: true }).catch(error => {
          if (lostScreen(error)) throw error
          return {}
        })
        if (has(now, 'password')) return [text(said)]
        outcome = readBack(a.text, now.value, clear)
        if (outcome !== 'other' || performance.now() >= until) break
      }
      if (outcome === 'other') failAfter(said, `The field now says "${plain(now.value, 200)}", which is not what was typed. Look before you go on.`, 'mismatch')
      return [text(outcome === 'same' ? `${said}; the field says so` : said)]
    },

    async key(s, a) {
      await takeover(s)
      const combo = String(a.text ?? '').trim()
      if (!combo) fail('text is required, e.g. "ctrl+s" or "Return".', 'input')
      if (policy.isSystemCombo(combo) && !s.systemKeys) fail(`${combo} acts on Windows itself and needs the system-keys grant (request_access with systemKeyCombos: true).`, 'not-granted')
      await keysTarget(s)
      await demandKeys(s, combo)
      const repeat = Math.max(1, Math.min(100, Math.round(Number(a.repeat ?? 1)) || 1))
      await show('key', cursor, { text: combo })
      await input(s, 'key', { combo, repeat })
      return [text(`pressed ${combo}${repeat > 1 ? ` ×${repeat}` : ''}`)]
    },

    async hold_key(s, a) {
      await takeover(s)
      const combo = String(a.text ?? '').trim()
      if (!combo) fail('text is required.', 'input')
      if (policy.isSystemCombo(combo) && !s.systemKeys) fail(`${combo} needs the system-keys grant.`, 'not-granted')
      await keysTarget(s)
      await demandKeys(s, combo)
      const seconds = Math.max(0.05, Math.min(10, Number(a.duration ?? 1) || 1))
      await show('key', cursor, { text: combo })
      await input(s, 'key', { combo, holdMs: Math.round(seconds * 1000) }, 20_000)
      return [text(`held ${combo} for ${seconds}s`)]
    },

    async cursor_position(s) {
      const c = await engine.call('cursor')
      const [x, y] = fromScreen(s, c)
      return [text(s.shot ? `[${x}, ${y}] in the last screenshot` : `[${c.x}, ${c.y}] on the screen (no screenshot yet)`)]
    },

    async read_clipboard(s) {
      if (!s.clipboardRead) fail('Reading the clipboard needs its own grant (request_access with clipboardRead: true).', 'not-granted')
      await demandClipboard()
      const r = await engine.call('clipboard-get')
      return [text(r.text ? r.text : '(the clipboard holds no text)')]
    },

    async write_clipboard(s, a) {
      if (!s.clipboardWrite) fail('Writing the clipboard needs its own grant (request_access with clipboardWrite: true).', 'not-granted')
      await demandClipboard()
      await engine.call('clipboard-set', { text: String(a.text ?? '') })
      return [text('clipboard written')]
    },

    async wait(s, a) {
      const seconds = Math.max(0, Math.min(30, Number(a.duration ?? 1) || 0))
      if (holder === s.thread) lastActivity = Date.now()
      await pause(seconds * 1000, 'waitMs')
      if (holder === s.thread) lastActivity = Date.now()
      return [text(`waited ${seconds}s`)]
    },

    async switch_display(s, a) {
      const screens = (await engine.call('screens')).screens
      const wanted = a.display
      const index =
        typeof wanted === 'number' ? wanted - 1 : screens.findIndex(d => lower(d.name).includes(lower(wanted)) || String(d.index + 1) === String(wanted))
      if (!screens[index]) fail(`There are ${screens.length} displays; use a number from 1 to ${screens.length}.`, 'input')
      s.display = index
      forget(s)
      return [text(`Display ${index + 1} selected. Take a screenshot to see it.`)]
    },

    async list_granted_applications(s) {
      if (!s.apps.length) return [text('Nothing is granted in this thread yet.')]
      const lines = s.apps.map(a => `- ${a.name} (${a.tier})`)
      const extras = [s.clipboardRead && 'read clipboard', s.clipboardWrite && 'write clipboard', s.systemKeys && 'system key combos'].filter(Boolean)
      return [text(`${lines.join('\n')}${extras.length ? `\nAlso granted: ${extras.join(', ')}.` : ''}`)]
    },

    async list_apps(s, a) {
      const [running, installed] = await Promise.all([windows(), installedApps()])
      const query = typeof a.query === 'string' ? a.query : ''
      const keep = app => policy.tierOf(app) !== 'deny' && (!query || policy.nameScore(query, app) >= 1)
      const open = new Map()
      for (const w of running) {
        const app = { name: appName(w), exe: w.exe, description: w.description }
        if (keep(app) && !open.has(lower(w.exe))) open.set(lower(w.exe), `- ${app.name} (${w.exe}, ${policy.tierOf(app)})`)
      }
      const names = installed.filter(i => keep({ name: i.name, alias: i.alias, exe: i.exe })).map(i => i.name)
      const limit = 150
      return [
        text(
          `Open now:\n${[...open.values()].join('\n') || '(none)'}\n\nInstalled (${names.length}${names.length > limit ? `, first ${limit}; pass query to narrow` : ''}):\n${names.slice(0, limit).join(', ')}`,
        ),
      ]
    },

    async open_application(s, a) {
      const wanted = String(a.app ?? '').trim()
      if (!wanted) fail('app is required.', 'input')
      const score = g => policy.nameScore(wanted, { name: g.name, alias: g.alias, exe: g.exes[0] })
      const app = s.apps.filter(g => score(g) >= 1).sort((x, y) => score(y) - score(x))[0]
      if (!app) fail(`"${wanted}" is not granted in this thread. Ask for it with request_access first.`, 'not-granted')
      await takeover(s)
      // The user asked to see it: it stays up when the screen is handed back.
      if (a.keep_open === true) keepOpen.add(app.name)
      await show('open', null, { text: app.name })
      const look = engine.can.settle ? '' : ' Take a screenshot to see it.'
      const mine = list => list.filter(w => grantFor(s, w) === app && !w.minimized)
      const before = await windows()
      const open = before.filter(w => grantFor(s, w) === app)
      // Windows can refuse it. Whatever is typed next would then go into another app.
      const bringUp = async hwnd => {
        const { activated } = await engine.call('activate', { hwnd })
        if (activated !== false) return
        let front
        for (const until = performance.now() + FOCUS_MS; ; await pause(POLL_MS)) {
          stillHolding(s)
          front = (await engine.call('foreground')).window
          if (front && grantFor(s, front) === app) return
          if (performance.now() >= until) break
        }
        failAfter(`opened ${app.name}`, `Windows did not bring it to the front${front ? `; "${label(front)}" is there` : ''}. Click into it before you type.`, 'target')
      }
      if (open.length) {
        await bringUp(open[0].hwnd)
        return [text(`${app.name} is in front.${look}`)]
      }
      if (!app.launch) fail(`Void Code does not know how to start ${app.name}. Ask the user to open it.`)
      const known = new Set(before.map(w => w.hwnd))
      await engine.call('launch', { target: app.launch })
      for (const until = performance.now() + appStartMs; performance.now() < until; ) {
        await pause(engine.can.settle ? 50 : 250)
        // Esc while the app starts: stop waiting for it, and do not bring it to the front.
        stillHolding(s)
        const now = await windows()
        let fresh = mine(now).filter(w => !known.has(w.hwnd))
        if (!fresh.length && !app.exes.length) {
          // A Store app: its exe is only known once its window is there.
          const fg = (await engine.call('foreground')).window
          if (fg && !known.has(fg.hwnd) && !policy.isShellWindow(fg) && policy.tierOf({ exe: fg.exe, description: fg.description }) !== 'deny') {
            app.exes.push(lower(fg.exe))
            fresh = [fg]
          }
        }
        if (fresh.length) {
          await bringUp(fresh[0].hwnd)
          lastActivity = Date.now()
          return [text(`${app.name} is open.${look}`)]
        }
      }
      if (s.batch) failAfter(`started ${app.name}`, 'No window of it showed up yet. Wait a moment.', 'timeout')
      return [text(`${app.name} was started but no window showed up yet. Wait a moment${engine.can.settle ? '' : ' and take a screenshot'}.`)]
    },

    async computer_batch(s, a) {
      const actions = Array.isArray(a.actions) ? a.actions : fail('actions must be a list of { action, ...arguments }.', 'input')
      if (!actions.length || actions.length > 50) fail('A batch holds 1 to 50 actions.', 'input')
      const look = a.look ?? 'auto'
      if (!LOOKS.has(look)) fail('look must be "auto", "picture", "elements" or "none".', 'input')
      // What can be seen to be wrong is said before anything is done.
      for (const [i, step] of actions.entries()) {
        const name = step?.action
        if (!BATCHABLE.has(name)) fail(`Action ${i + 1}: "${name}" cannot run in a batch. Nothing was done.`, 'input')
        const wrong = AIMED.has(name) ? aimOf(step).error : null
        if (wrong) fail(`Action ${i + 1} (${name}): ${wrong} Nothing was done.`, 'input')
      }
      s.batch = { acted: false }
      try {
        return await runBatch(s, actions, look)
      } finally {
        s.batch = null
      }
    },
  }
  const BATCHABLE = new Set(['screenshot', 'read_screen', 'zoom', 'left_click', 'double_click', 'triple_click', 'right_click', 'middle_click', 'mouse_move', 'left_click_drag', 'left_mouse_down', 'left_mouse_up', 'scroll', 'type', 'key', 'hold_key', 'open_application', 'cursor_position', 'wait', 'wait_for'])
  const AIMED = new Set([...Object.keys(MOUSE), 'mouse_move', 'scroll'])
  const WAITS = new Set(['wait', 'wait_for'])

  async function runBatch(s, actions, look) {
    let moving = false
    let looks = false
    const done = []
    let last = []
    for (const [i, step] of actions.entries()) {
      const name = step.action
      const next = actions[i + 1]?.action
      // In the middle the model would not get to see it, and clicks would be checked against a picture it does not have.
      if ((name === 'read_screen' || name === 'screenshot') && next) {
        done.push(`${i + 1}. ${name} left out: a batch shows how it ends`)
        looks = true
        continue
      }
      meters.getStore()?.steps.push(name)
      try {
        if (s.ended?.()) stillHolding(s)
        last = await tools[name](s, step)
        moving = false
        if (ACTS.has(name)) {
          s.batch.acted = true
          // The next step finds a quiet screen. Before a wait it is that wait's part, at the end that of the picture.
          if (engine.can.settle && (next ? !WAITS.has(next) : look !== 'none')) moving = await settle(s, settleAfter(name))
        } else if (WAITS.has(name) && holder === s.thread) s.batch.acted = true
      } catch (error) {
        if (!(error instanceof ToolError)) throw error
        if (error.done) {
          s.batch.acted = true
          done.push(`${i + 1}. ${error.done}`)
        }
        const before = done.length ? `\nDone before it:\n${done.join('\n')}` : ''
        const what = `Action ${i + 1} (${name}) ${error.done ? 'did not come out as meant' : 'failed'}: ${error.message}${before}\nThe rest of the batch did not run.`
        if (lostScreen(error) || !s.batch.acted || !engine.can.settle || holder !== s.thread) fail(what, error.kind)
        // Something was done, so the model needs to see where that led. It may not come as an error: such a result
        // takes text only (Claude's API), and it would read as if nothing had happened.
        meters.getStore().stopped = error.kind
        return withPicture(s, [text(`THE BATCH STOPPED EARLY. ${what}`)], await settle(s))
      }
      done.push(`${i + 1}. ${name === 'read_screen' ? 'read the screen' : last.filter(c => c.type === 'text').map(c => c.text).join(' ')}`)
    }
    const images = last.filter(c => c.type === 'image')
    const read = actions.at(-1).action === 'read_screen'
    const content = [...images, text(done.join('\n')), ...(read ? last.filter(c => c.type === 'text') : [])]
    if (look === 'none' || images.length || read) return content
    if (engine.can.settle && (s.batch.acted || looks)) return withPicture(s, content, moving, look)
    return looks ? [...(await screenshot(s)), ...content] : content
  }

  /** Runs one tool and records its figures, also when it fails. */
  async function measured(s, name, args) {
    const meter = { busy: 0, since: 0, engineMs: 0, waitMs: 0, pauseMs: 0, settleMs: 0, pixels: 0, steps: [], stopped: null }
    const at = new Date().toISOString()
    const from = performance.now()
    const held = holder === s.thread
    const takeBefore = s.take
    let content = []
    let error = null
    try {
      content = await meters.run(meter, () => perform(s, name, args))
      return content
    } catch (e) {
      error = e instanceof ToolError ? e.kind : 'internal'
      throw e
    } finally {
      const ms = performance.now() - from
      metrics.record({
        at,
        // Only calls that had the screen belong to a takeover.
        take: held || holder === s.thread || s.take !== takeBefore ? s.take : null,
        tool: name,
        ...(name === 'computer_batch' ? { steps: meter.steps } : {}),
        ms: Math.round(ms),
        engineMs: Math.round(Math.min(ms, meter.engineMs)),
        waitMs: Math.round(meter.waitMs),
        pauseMs: Math.round(meter.pauseMs),
        // Part of engineMs: waiting for a quiet screen.
        ...(meter.settleMs ? { settleMs: Math.round(meter.settleMs) } : {}),
        imageBytes: content.reduce((sum, c) => sum + (c.type === 'image' ? Buffer.byteLength(String(c.data ?? ''), 'base64') : 0), 0),
        // What the pictures cost the model goes by their size.
        ...(meter.pixels ? { imagePixels: meter.pixels } : {}),
        // Also when the result is none, because something was done before it stopped.
        error: error ?? meter.stopped,
      })
    }
  }

  /**
   * lost: () => whether nobody waits for the result any more (the user stopped the agent), so the model never gets it.
   * ended: the same, asked before each thing that is done.
   */
  async function runTool(thread, name, args, { lost = () => false, ended = lost } = {}) {
    const s = session(thread)
    const arrived = performance.now()
    if (!Object.hasOwn(tools, name)) return { isError: true, content: [text(`Unknown tool ${name}.`)] }
    try {
      if (!enabled()) fail('Computer use is switched off in Void Code (Settings → Agents → Computer Use).')
      const content = await serial(async () => {
        noteSeen(s, arrived)
        s.ended = ended
        try {
          if (ended()) fail('The agent was stopped, so this was not done.', 'handed-back')
          const result = await measured(s, name, args ?? {})
          delivered(s, { lost: lost() })
          return result
        } catch (error) {
          delivered(s, { failed: true, listed: error.listed === true, lost: lost() })
          throw error
        } finally {
          s.ended = null
        }
      })
      if (holder === thread) lastActivity = Date.now()
      return { content }
    } catch (error) {
      return { isError: true, content: [text(error instanceof ToolError ? error.message : `Computer use failed: ${String(error?.message ?? error)}`)] }
    } finally {
      s.answeredAt = performance.now()
    }
  }

  // ---- approval card selections ----

  const selections = new Map()
  const SELECTION_TTL = 10 * 60_000

  function rememberSelection(picked) {
    const now = Date.now()
    for (const [id, entry] of selections) if (now - entry.at > SELECTION_TTL) selections.delete(id)
    while (selections.size >= 200) selections.delete(selections.keys().next().value)
    selections.set(picked.id, { apps: picked.apps, extras: picked.extras, at: now })
  }

  // ---- approval cards Void Code's window shows on its own ----
  // Claude and Codex pass the MCP server's question on to T3 Code, which shows the card in the thread. Antigravity
  // and the Gemini CLI do not, so their MCP server leaves the card here, the window of that thread fetches it
  // (/v1/asks) and sends the answer (/v1/answer), and the MCP server waits for it (/v1/ask/wait). Only what the
  // card asked for can be allowed; without an answer nothing is.

  const asks = new Map()
  const ASK_TTL = 15 * 60_000

  function settleAsk(entry, answer) {
    if (entry.answer) return false
    entry.answer = answer
    for (const wake of entry.waiters) wake()
    entry.waiters.clear()
    return true
  }

  function sweepAsks() {
    const now = Date.now()
    for (const [id, entry] of asks) {
      if (now - entry.at <= ASK_TTL) continue
      settleAsk(entry, { cancelled: true })
      asks.delete(id)
    }
  }

  /** Asks of a thread that still wait for the user; ends those whose turn is over (the user stopped it). */
  async function openAsks(thread) {
    sweepAsks()
    const open = [...asks.values()].filter(entry => entry.thread === thread && !entry.answer)
    if (!open.length) return []
    const turn = await latestTurn(thread)
    if (turn && !turn.running) {
      for (const entry of open) if (Date.now() - entry.at > 3000) settleAsk(entry, { cancelled: true })
    }
    return open.filter(entry => !entry.answer).map(entry => ({ id: entry.id, at: entry.at, card: entry.card }))
  }

  function answerAsk(raw) {
    let value
    try {
      value = JSON.parse(String(raw ?? ''))
    } catch {
      return 400
    }
    const entry = typeof value?.id === 'string' ? asks.get(value.id) : null
    if (!entry) return 404
    if (entry.answer) return 409
    if (value.accept !== true) {
      settleAsk(entry, { accept: false })
      return 200
    }
    const wantedApps = new Set(Array.isArray(value.apps) ? value.apps : [])
    const wantedExtras = new Set(Array.isArray(value.extras) ? value.extras : [])
    // Only what this card asked for: the window can narrow a request, never widen it.
    const apps = entry.card.apps.map(a => a.app).filter(name => wantedApps.has(name))
    const extras = entry.card.extras.filter(extra => wantedExtras.has(extra))
    settleAsk(entry, { accept: true, apps, extras })
    return 200
  }

  function cancelThreadAsks(thread) {
    for (const [id, entry] of asks) {
      if (entry.thread !== thread) continue
      settleAsk(entry, { cancelled: true })
      asks.delete(id)
    }
  }

  /**
   * The thread of an MCP server Antigravity started without the thread's variables: the one of its ancestors, when it is
   * one of Void Code's. T3CODE_THREAD_ID first, as the app that started the agent sets it anew; VOID_THREAD_ID alone
   * could come from further up (see mcp.mjs).
   */
  async function threadOfProcess(pid) {
    if (!Number.isInteger(pid) || pid <= 4) return null
    for (const name of ['T3CODE_THREAD_ID', 'VOID_THREAD_ID']) {
      const found = await engine.call('ancestor-env', { pid, name, depth: 6 })
      const value = typeof found?.value === 'string' ? found.value.trim() : ''
      if (value) return THREAD_ID.test(value) && (await knownThread(value)) ? value : null
    }
    return null
  }

  // ---- HTTP ----

  async function handle(req, res, url, body) {
    const json = (status, value) => res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(value))
    if (url.pathname === '/v1/health') return json(200, { ok: true, enabled: enabled(), active: Boolean(holder) })
    if (req.headers['x-void-token'] !== token) {
      healToken()
      return json(401, { ok: false, error: 'token' })
    }

    if (req.method === 'GET' && url.pathname === '/v1/overlay') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
      res.write(`data: ${JSON.stringify({ type: holder ? 'start' : 'idle', compact: compactNow, shared: sharedNow })}\n\n`)
      overlays.add(res)
      const ping = setInterval(() => res.write(': ping\n\n'), 20_000)
      res.on('close', () => {
        clearInterval(ping)
        overlays.delete(res)
      })
      return
    }
    if (req.method === 'GET' && url.pathname === '/v1/attach') {
      // A thread's MCP server stays connected here for as long as it lives.
      const thread = url.searchParams.get('thread') ?? ''
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
      res.write(': attached\n\n')
      attached.set(thread, (attached.get(thread) ?? 0) + 1)
      const ping = setInterval(() => res.write(': ping\n\n'), 20_000)
      res.on('close', () => {
        clearInterval(ping)
        const left = (attached.get(thread) ?? 1) - 1
        if (left > 0) attached.set(thread, left)
        else {
          attached.delete(thread)
          cancelThreadAsks(thread)
          if (holder === thread) void serial(() => release('detached'))
        }
      })
      return
    }
    if (req.method !== 'POST') return json(405, { ok: false })
    const thread = typeof body?.thread === 'string' && body.thread ? body.thread : null
    if (url.pathname === '/v1/stop') {
      await release('escape')
      return json(200, { ok: true })
    }
    if (url.pathname === '/v1/whoami') {
      try {
        return json(200, { ok: true, thread: await threadOfProcess(Number(body?.pid)) })
      } catch (error) {
        return json(200, { ok: false, thread: null, error: String(error?.message ?? error) })
      }
    }
    if (!thread) return json(400, { ok: false, error: 'thread' })
    if (url.pathname === '/v1/thread') return json(200, { ok: true, known: await knownThread(thread) })
    if (!(await knownThread(thread))) {
      return json(200, url.pathname === '/v1/tool' ? { isError: true, content: [{ type: 'text', text: NOT_OURS }] } : { ok: false, error: NOT_OURS })
    }
    if (url.pathname === '/v1/ask') {
      if (!enabled()) return json(200, { ok: false, error: 'Computer use is switched off in Void Code (Settings → Agents → Computer Use).' })
      const card = parseAskCard(body.card)
      if (!card) return json(400, { ok: false, error: 'card' })
      sweepAsks()
      if (asks.has(card.id)) return json(409, { ok: false, error: 'card' })
      asks.set(card.id, { id: card.id, thread, card, at: Date.now(), answer: null, waiters: new Set() })
      // The card shows in Void Code's window, which is hidden while a thread has the screen.
      if (holder === thread) await serial(() => release('asking'))
      broadcast({ type: 'ask', thread })
      return json(200, { ok: true })
    }
    if (url.pathname === '/v1/ask/wait') {
      const entry = asks.get(String(body.id ?? ''))
      if (!entry || entry.thread !== thread) return json(200, { ok: true, state: 'gone' })
      if (!entry.answer) {
        const waitMs = Math.max(0, Math.min(25_000, Number(body.waitMs) || 0))
        await new Promise(resolve => {
          const timer = setTimeout(done, waitMs)
          function done() {
            clearTimeout(timer)
            entry.waiters.delete(done)
            res.off('close', done)
            resolve()
          }
          entry.waiters.add(done)
          res.on('close', done)
        })
      }
      if (!entry.answer) return json(200, { ok: true, state: 'pending' })
      asks.delete(entry.id)
      if (entry.answer.cancelled) return json(200, { ok: true, state: 'cancelled' })
      return json(200, { ok: true, state: 'answered', accept: entry.answer.accept, selection: entry.answer.accept ? { apps: entry.answer.apps, extras: entry.answer.extras } : null })
    }
    if (url.pathname === '/v1/ask/cancel') {
      const entry = asks.get(String(body.id ?? ''))
      if (entry && entry.thread === thread) {
        settleAsk(entry, { cancelled: true })
        asks.delete(entry.id)
      }
      return json(200, { ok: true })
    }
    if (url.pathname === '/v1/tool') return json(200, await runTool(thread, String(body.name ?? ''), body.args, { lost: () => res.destroyed }))
    if (url.pathname === '/v1/resolve') {
      if (!enabled()) return json(200, { ok: false, error: 'Computer use is switched off in Void Code (Settings → Agents → Computer Use).' })
      try {
        const names = (Array.isArray(body.apps) ? body.apps : []).map(String).filter(Boolean).slice(0, 20)
        // The approval card shows in Void Code's window, which is hidden while a thread has the screen.
        if (holder === thread) await serial(() => release('asking'))
        return json(200, { ok: true, apps: await serial(() => resolveApps(names)), granted: session(thread).apps.map(a => a.name) })
      } catch (error) {
        return json(200, { ok: false, error: String(error?.message ?? error) })
      }
    }
    if (url.pathname === '/v1/selection/take') {
      // What the user ticked on the approval card with this id; read once.
      const id = String(body.id ?? '')
      const picked = selections.get(id) ?? null
      selections.delete(id)
      return json(200, { ok: true, selection: picked ? { apps: picked.apps, extras: picked.extras } : null })
    }
    if (url.pathname === '/v1/grant') {
      grant(session(thread), Array.isArray(body.apps) ? body.apps : [], body)
      return json(200, { ok: true, granted: session(thread).apps.map(a => ({ name: a.name, tier: a.tier })) })
    }
    return json(404, { ok: false })
  }

  /** Asks for the port; "listening" comes when it is ours, later with waitForPort (extensions/ports.mjs) when it is taken. */
  function listen(port = PORT) {
    const server = http.createServer((req, res) => {
      if (!loopbackHost(req.headers.host)) return res.writeHead(403).end()
      // Node's parser accepts absolute-form targets that WHATWG URL refuses ("GET http://[/"). A throw here would be
      // an uncaught exception in T3's server process, so a target that cannot be parsed is a plain 400.
      let url
      try {
        url = new URL(req.url ?? '/', 'http://127.0.0.1')
      } catch {
        return res.writeHead(400).end()
      }
      // App icons for the approval card in Void Code's own window: nothing secret, so no token, but only that window.
      if (url.pathname === '/v1/icon' && req.method === 'GET' && (!req.headers.origin || windowOrigin(req.headers.origin))) {
        void appIcon(url.searchParams.get('target') ?? '').then(png => {
          const headers = { 'Access-Control-Allow-Origin': req.headers.origin ?? '*', 'Cache-Control': 'max-age=3600', Vary: 'Origin' }
          if (!png) return res.writeHead(404, headers).end()
          res.writeHead(200, { ...headers, 'Content-Type': 'image/png' }).end(png)
        })
        return
      }
      // The approval card in Void Code's own window says which of the asked apps the user ticked. Only that window may
      // send it, and it can only narrow what the request asked for: the MCP server grants the ticked apps of its own
      // request and nothing else. Plain text, so the browser sends it without a preflight. Since T3 Code 0.1.12 the
      // window leaves out its own Origin on loopback requests (see extensions/host.mjs); web pages always send one.
      if (url.pathname === '/v1/selection' && (req.method === 'POST' || req.method === 'OPTIONS') && (!req.headers.origin || windowOrigin(req.headers.origin))) {
        const headers = { 'Access-Control-Allow-Origin': req.headers.origin ?? 't3code://app', 'Access-Control-Allow-Private-Network': 'true', 'Cache-Control': 'no-store', Vary: 'Origin' }
        if (req.method === 'OPTIONS') return res.writeHead(204, { ...headers, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type' }).end()
        let raw = ''
        req.on('data', chunk => {
          raw += chunk
          if (raw.length > 16 * 1024) req.destroy()
        })
        req.on('end', () => {
          const picked = parseSelection(raw)
          if (!picked) return res.writeHead(400, headers).end()
          rememberSelection(picked)
          res.writeHead(200, { ...headers, 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }))
        })
        return
      }
      // The cards a thread waits on, for the window of that thread, and the user's answer to one (see openAsks). Same
      // rule as the ticks above: only Void Code's window, and an answer allows at most what its card asked for.
      if ((url.pathname === '/v1/asks' || url.pathname === '/v1/answer') && (!req.headers.origin || windowOrigin(req.headers.origin))) {
        const headers = { 'Access-Control-Allow-Origin': req.headers.origin ?? 't3code://app', 'Access-Control-Allow-Private-Network': 'true', 'Cache-Control': 'no-store', Vary: 'Origin' }
        if (req.method === 'OPTIONS') return res.writeHead(204, { ...headers, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type' }).end()
        if (url.pathname === '/v1/asks' && req.method === 'GET') {
          const thread = url.searchParams.get('thread') ?? ''
          if (!THREAD_ID.test(thread)) return res.writeHead(400, headers).end()
          void openAsks(thread).then(
            list => res.writeHead(200, { ...headers, 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, asks: list })),
            () => res.writeHead(500, headers).end(),
          )
          return
        }
        if (url.pathname === '/v1/answer' && req.method === 'POST') {
          let raw = ''
          req.on('data', chunk => {
            raw += chunk
            if (raw.length > 16 * 1024) req.destroy()
          })
          req.on('end', () => {
            const status = answerAsk(raw)
            res.writeHead(status, { ...headers, 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: status === 200 }))
          })
          return
        }
        return res.writeHead(405, headers).end()
      }
      // Web pages always send Origin; local programs never do.
      if (req.headers.origin) return res.writeHead(403).end()
      let raw = ''
      req.on('data', chunk => {
        raw += chunk
        if (raw.length > 2 * 1024 * 1024) req.destroy()
      })
      req.on('end', async () => {
        let body = null
        try {
          body = raw ? JSON.parse(raw) : null
        } catch {
          return res.writeHead(400).end()
        }
        try {
          await handle(req, res, url, body)
        } catch (error) {
          if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, error: String(error?.message ?? error) }))
        }
      })
    })
    server.on('error', () => {})
    server.once('listening', takeOver)
    server.listen(port, '127.0.0.1')
    server.unref()
    return server
  }

  /** Windows a previous run put aside and could not give back (it was killed): give them back now. */
  async function restoreLeftovers() {
    let leftover = []
    try {
      leftover = JSON.parse(fs.readFileSync(hiddenFile, 'utf8')).hwnds ?? []
    } catch {}
    if (!leftover.length) return
    try {
      await engine.call('restore', { hwnds: leftover })
    } catch {}
    hidden = []
    saveHidden()
  }

  async function selfTest() {
    const screens = (await engine.call('screens')).screens
    const shot = await engine.call('capture', { display: 0, width: 64, height: 36, quality: 50, test: true })
    // During an action a wait that fails is passed over, so here is where it shows. After an Esc the engine refuses to wait
    // until the next takeover; that is no fault.
    if (engine.can.settle) {
      await engine.call('settle', { display: 0, whole: true, firstMs: 80, quietMs: 40, timeoutMs: 400 }).catch(error => {
        if (!stoppedByUser(error)) throw error
      })
    }
    return { screens: screens.length, capture: Boolean(shot.data) }
  }

  return {
    listen,
    runTool,
    resolveApps: names => serial(() => resolveApps(names)),
    grant: (thread, apps, flags) => grant(session(thread), apps, flags),
    release: reason => serial(() => release(reason)),
    selfTest,
    stopEngine: () => engine.stop(),
    metricsWritten: () => metrics.flush(),
    get holder() {
      return holder
    },
    token,
  }
}
