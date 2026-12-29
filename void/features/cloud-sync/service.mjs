// Cloud Sync's service: a small web server for this PC only (127.0.0.1:24864, base + 4), through which the window gives
// the orders and sees how they stand. It owns the engine (lib/engine.mjs), and it is there only while the switch is on:
// switched off nothing listens, nothing is opened and nothing is read.
//
// Everything below /v1/cloud-sync/. Answers are JSON, { ok: true, … } or { ok: false, error: code, text }, where text is
// the sentence for it. Bodies are JSON as well (sent as text/plain, so the page needs no preflight). ?language=de|en
// says which language the window has; without it, the last one counts.
//   GET  state            how everything stands (view()); the page asks again every second while something runs. storage:
//                         "no_keyring" where a Linux computer has nothing to keep the access in: no cloud can be set up
//   GET  report           the last run in sentences, and as data
//   GET  preview          what the last preview found; notes: sentences about what it noticed; waits: more
//                         may come, as another PC could not be read
//   GET  projects         projects of this PC and the cloud, with where they go on here
//   GET  clouds           { folders: [{ name, folder }] }: folders on this PC that a cloud program keeps in sync
//   POST login            { address, localHttp? } → { url } for the browser; state.login says how it goes on
//   POST login/cancel     no longer waits, and gives back what it got
//   POST look             { access } → { vault, known, changed, twins }: whether another PC has set up this cloud already,
//                         whether this one has its key, whether the password was changed since, and other folders with
//                         the name of Cloud Sync beside it. Changes nothing
//   POST connect          { access, password, deviceName, replaceVault?, unseen?, reset? } → { created }. access:
//                         { kind: 'folder', folder }, { kind: 'webdav', address, name, password, localHttp? } or
//                         { kind: 'nextcloud' } after the login. reset: this PC has the key and sets this password first
//   POST password         { password }: another one for the cloud this PC is connected with
//   POST disconnect       → { passwordRemoved, accessRemoved }
//   POST selection        { all: true } or { projects: [id, null for the threads without a project] }
//   POST project          { id, folder: string|null, projectId? }
//   POST preview          { kind: 'save'|'fetch' }, begins one
//   POST run              { kind: 'save'|'fetch'|'sync', threads?, withoutBackup? }, begins one
//   POST pause, resume, cancel
//   POST retry            tries again to open the notes of Cloud Sync, after state "error"
//
// Password, key, name and address of the cloud come in here and never go out again: not in an answer, not in the log and
// not in an error, which are codes. Titles of threads are only in answers to the window.
//
// One engine for each database. T3 Code itself lets only one server have a data folder, and only that one has the
// bridge (VoidSyncBridge.ts); of the servers on this PC only the one with this port has an engine. So it starts when
// both are here, and a second Void Code, or the new one during an update, waits for the port and goes on from there.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { loopbackHost, windowOrigin } from '../../extensions/host.mjs'
import { note } from '../../extensions/log.mjs'
import { servicePort, waitForPort } from '../../extensions/ports.mjs'
import { findCloudFolders } from './lib/cloud-folders.mjs'
import { CloudSyncError, fail } from './lib/crypto.mjs'
import { createEngine, openAccess } from './lib/engine.mjs'
import { checkedAddress } from './lib/http.mjs'
import { disconnect as takeBackPassword, startLogin } from './lib/login-nextcloud.mjs'
import { nextcloudFiles } from './lib/remote-webdav.mjs'
import { describe, describeError, describeWarnings, somethingWaits } from './lib/report.mjs'

export const BRIDGE = Symbol.for('void.cloud-sync.v1')
const PREFIX = '/v1/cloud-sync/'
const WINDOW = 't3code://app'
const MAX_BODY = 1024 * 1024
const LOOK_MS = 1000
/** So often a computer without a keyring is asked again while somebody looks at the page. */
const STORAGE_MS = 5000
/** How often a keyring is asked that may still have the access of a cloud this PC left. */
const LEFTOVER_MS = 60_000
/** So long an app password that nobody used is kept for the next try. */
const LOGIN_KEPT_MS = 20 * 60_000
const TAKE_BACK_MS = 15_000
const RUNS = new Set(['save', 'fetch', 'sync'])
/** A run that ended with one of these goes on by itself after a restart; the rest needs the user. */
const PASSES = new Set(['offline', 'busy', 'truncated', 'locked'])
/** The run is in the process of the server. One that ends it each time must not do so at every start. */
const TRIES = 3
/** Errors with a sentence of their own. What else may happen is told as `other`. */
const isSaid = code => typeof code === 'string' && describeError(code) !== describeError('other')

const real = folder => {
  try {
    return fs.realpathSync.native(folder)
  } catch {
    return path.resolve(folder)
  }
}
const isBelow = (parent, child) => {
  const between = path.relative(real(parent), real(child))
  return between !== '' && !between.startsWith('..') && !path.isAbsolute(between)
}

/**
 * Whether this Void Code may use that cloud. A copy of the app that was started for a test (VOID_PORT_BASE) must never
 * reach the user's: only a folder for temporary files, or a server that runs on this PC for the test.
 */
export function cloudAllowed(access, env = process.env) {
  if (env.VOID_PORT_BASE === undefined || env.VOID_PORT_BASE === '') return true
  if (access?.kind === 'folder') return typeof access.folder === 'string' && isBelow(os.tmpdir(), access.folder)
  try {
    return /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])$/.test(checkedAddress(access?.address, { localHttp: true }).hostname)
  } catch {
    return false
  }
}

/**
 * @param {object} options
 * @param {string} options.dataDir          the extension's data folder
 * @param {() => boolean} options.enabled   the switch, as it is stored now
 * @param {object} [options.deps]           for tests: port, env, bridge(), engine (options of createEngine), login
 *   (options of startLogin), retryMs, lookMs, places (options of findCloudFolders)
 */
export function createCloudSyncService({ dataDir, enabled, deps = {} }) {
  const env = deps.env ?? process.env
  const findBridge = deps.bridge ?? (() => globalThis[BRIDGE])
  const loginOptions = deps.login ?? {}
  const languageFile = path.join(dataDir, 'language')

  let server = null, holdsPort = false
  let engine = null, bridge = null, engineError = null, timer = null
  let login = null, preview = null
  let storage = null, storageAt = 0, leftoverTimer = null
  let language = null
  /** Counts what is switched, so that whatever still waits sees that it is late. */
  let round = 0

  // ---- small things ----

  const say = line => note(`cloud-sync: ${line}`)
  const sayError = (what, error) => say(`${what}: ${isSaid(error?.code) ? error.code : [error?.name, error?.code].filter(value => typeof value === 'string' && /^[\w.-]{1,60}$/.test(value)).join(' ')}`)

  /** The language for the name of a copy, also for a run that goes on before any window has asked. */
  function currentLanguage() {
    if (language) return language
    try {
      language = fs.readFileSync(languageFile, 'utf8').trim() === 'de' ? 'de' : 'en'
    } catch {
      language = 'en'
    }
    return language
  }
  function setLanguage(next) {
    if (!['de', 'en'].includes(next) || next === currentLanguage()) return
    language = next
    try {
      fs.mkdirSync(dataDir, { recursive: true })
      fs.writeFileSync(languageFile, next)
    } catch {}
  }

  const failure = code => ({ code: isSaid(code) ? code : 'other', text: describeError(code, currentLanguage()) })
  const codeOf = error => error?.name === 'AbortError' ? 'cancelled' : error?.code
  const allow = access => cloudAllowed(access, env) || fail('test_copy', 'a test copy of the app stays away from the cloud')
  const takeBack = async access => {
    allow({ kind: 'webdav', address: access.address })
    return takeBackPassword(access, { ...loginOptions, localHttp: access.localHttp === true, signal: access.signal ?? AbortSignal.timeout(TAKE_BACK_MS) })
  }

  // ---- the engine ----

  /** Looks for the server's bridge until it is there, and starts the engine with it. */
  function follow() {
    clearTimeout(timer)
    const mine = round
    const found = findBridge()
    if (!found || found.closing?.aborted) {
      timer = setTimeout(follow, deps.lookMs ?? LOOK_MS)
      timer.unref()
      return
    }
    bridge = found
    // The end of the server: a run stops where it is and goes on next time. Nobody waits for it.
    found.closing?.addEventListener('abort', () => {
      if (bridge !== found) return
      bridge = null
      void stopEngine()
      if (round === mine && holdsPort) follow()
    }, { once: true })
    void Promise.resolve(found.ready).then(() => {
      if (round === mine && bridge === found) startEngine(found)
    })
  }

  function startEngine(found) {
    engineError = null
    try {
      engine = createEngine({
        dir: dataDir, bridge: found, host: () => found.host(), language: currentLanguage, takeBack,
        openRemote: (access, signal) => openAccess(allow(access) && access, signal),
        ...deps.engine,
      })
    } catch (error) {
      engineError = codeOf(error) ?? 'other'
      return sayError('could not start', error)
    }
    say('ready')
    lookAtStorage()
    const open = engine.unfinished()
    if (!open || open.paused || open.failed && !PASSES.has(open.failed) || !engine.status().connected) return
    const tries = (open.tries ?? 0) + 1
    if (tries > TRIES) return say(`${open.kind} was cut off ${TRIES} times and waits for the user`)
    begin({ ...open, tries })
  }

  /**
   * Whether the access can be kept here. Once it can, nobody has to ask again: what goes wrong then says so itself. While
   * a keyring may still have the access of a cloud this PC left, it is asked now and then, also without a window.
   */
  function lookAtStorage() {
    clearTimeout(leftoverTimer)
    if (engine?.status().leftover) {
      leftoverTimer = setTimeout(lookAtStorage, deps.leftoverMs ?? LEFTOVER_MS)
      leftoverTimer.unref()
    } else if (storage === 'ready') return
    if (!engine || Date.now() - storageAt < (deps.storageMs ?? STORAGE_MS)) return
    storageAt = Date.now()
    const mine = engine
    mine.storage().then(found => { if (engine === mine) storage = found }, () => {})
  }

  async function stopEngine() {
    const old = engine
    engine = null
    clearTimeout(leftoverTimer)
    storage = null
    storageAt = 0
    preview = null
    await old?.close().catch(error => sayError('did not end well', error))
  }

  const ready = () => {
    if (engine) return engine
    throw Object.assign(new CloudSyncError(engineError ?? 'not_ready', 'the engine is not there'), { status: 503 })
  }
  const idle = () => {
    const found = ready()
    if (found.status().running) fail('running', 'another run is not over yet')
    return found
  }

  /** Begins a run and leaves it to itself: state and report tell the rest. */
  function begin({ kind, threads = null, withoutBackup = false, tries = 0 }) {
    preview = null
    say(`${kind} begins`)
    engine[kind]({ ...(threads ? { threads } : {}), ...(withoutBackup ? { withoutBackup } : {}), ...(tries ? { tries } : {}) }).then(
      ({ end, error, items }) => say(`${kind} ${end}${error ? ` (${error})` : ''}, ${items.length} entries`),
      error => sayError(kind, error),
    )
  }

  // ---- the login of a Nextcloud ----

  /** An app password nobody uses must not stay valid. */
  const giveBack = ({ granted, localHttp }) => {
    if (granted) void takeBack({ ...granted, localHttp }).catch(error => sayError('the unused password was not taken back', error))
  }
  function dropLogin() {
    const old = login
    login = null
    if (!old) return
    clearTimeout(old.timer)
    old.stop.abort(new CloudSyncError('cancelled', 'the login was cancelled'))
    old.flow?.cancel()
    // connect() is using it right now, and gives it back when nothing comes of that.
    if (!old.used) giveBack(old)
  }

  async function beginLogin({ address, localHttp = false, deviceName }) {
    ready()
    dropLogin()
    allow({ kind: 'webdav', address })
    const mine = login = { state: 'waiting', error: null, granted: null, localHttp: localHttp === true, stop: new AbortController(), flow: null, timer: null }
    try {
      mine.flow = await startLogin(address, { ...loginOptions, device: typeof deviceName === 'string' ? deviceName : undefined, localHttp: mine.localHttp, signal: mine.stop.signal })
    } catch (error) {
      if (login === mine) login = null
      throw error
    }
    if (login !== mine) fail('cancelled', 'the login was cancelled')
    mine.flow.wait().then(granted => {
      mine.granted = granted
      if (login !== mine) return giveBack(mine)
      mine.state = 'granted'
      mine.timer = setTimeout(() => { if (login === mine) dropLogin() }, LOGIN_KEPT_MS)
      mine.timer.unref()
    }, error => {
      if (login !== mine) return
      sayError('login', error)
      Object.assign(mine, { state: 'failed', error: codeOf(error) ?? 'other' })
    })
    return { url: mine.flow.url }
  }

  /** The way into a cloud that the window means, for the engine. */
  function wayInto(access) {
    let way = null
    if (access?.kind === 'folder' && typeof access.folder === 'string' && path.isAbsolute(access.folder)) way = { kind: 'folder', folder: access.folder }
    if (access?.kind === 'webdav' && [access.address, access.name, access.password].every(value => typeof value === 'string')) {
      way = { kind: 'webdav', address: access.address, name: access.name, password: access.password, localHttp: access.localHttp === true }
    }
    if (access?.kind === 'nextcloud') {
      if (!login?.granted) fail('no_login', 'nobody has signed in')
      const { address, name, userId, password: own } = login.granted
      way = { kind: 'webdav', address: nextcloudFiles(new URL(address), userId), name, password: own, localHttp: login.localHttp, login: address }
    }
    return way ?? fail('invalid', 'not a way into a cloud')
  }

  async function connect({ access, password, deviceName, replaceVault, unseen, reset }) {
    const found = idle()
    if (typeof password !== 'string') fail('invalid', 'a password is needed')
    const way = wayInto(access)
    const used = way.login ? login : null
    if (used) used.used = true
    try {
      // Forgotten, but this PC still has the key: it sets this one first.
      if (reset === true) await found.changePassword({ access: way, password })
      const { created } = await found.connect({ access: way, password, deviceName, replaceVault: replaceVault === true, unseen: unseen === true })
      say('connected')
      // The engine has it now.
      if (used) clearTimeout(used.timer)
      if (used && login === used) login = null
      if (!used) dropLogin()
      return { created }
    } catch (error) {
      if (used) used.used = false
      if (used && login !== used) giveBack(used)
      throw error
    }
  }

  // ---- what the window sees ----

  const summary = report => report && { kind: report.kind, startedAt: report.startedAt, endedAt: report.endedAt, end: report.end, error: report.error && failure(report.error), headline: describe(report, currentLanguage()).headline, waits: somethingWaits(report) }

  function view() {
    const status = engine?.status()
    return {
      // waiting: Void Code is still starting; error: the notes of Cloud Sync cannot be opened
      state: engine ? 'ready' : engineError ? 'error' : 'waiting',
      error: engineError && failure(engineError),
      connected: status?.connected ?? false,
      storage: storage ?? 'ready',
      leftover: status?.leftover ?? false,
      cloud: status?.cloud ?? null,
      device: status?.device ? { name: status.device.name } : { name: os.hostname() },
      selection: status?.selection ?? { all: true },
      twins: status?.twins ?? [],
      passwordOpen: status?.passwordOpen ?? false,
      running: status?.running ?? null,
      unfinished: status?.unfinished ? { kind: status.unfinished.kind, paused: status.unfinished.paused === true, failed: status.unfinished.failed ?? null } : null,
      report: summary(status?.report ?? null),
      preview: preview && { kind: preview.kind, at: preview.at },
      login: login && { state: login.state, error: login.error && failure(login.error) },
    }
  }

  const routes = {
    'GET state': () => {
      lookAtStorage()
      return view()
    },
    'GET report': () => {
      const { report } = ready().status()
      return { report: report && { ...report, ...summary(report), lines: describe(report, currentLanguage()).lines } }
    },
    'GET preview': () => ({ preview }),
    'GET projects': async () => {
      const found = ready()
      const { selection } = found.status()
      const isSelected = id => selection.projects === undefined || selection.projects.includes(id)
      return { projects: (await found.projects()).map(project => ({ ...project, selected: isSelected(project.id) })), withoutProject: { selected: isSelected(null) } }
    },
    // A test copy never hears of the user's folders.
    'GET clouds': async () => ({ folders: (await findCloudFolders({ env, home: os.homedir(), ...deps.places })).filter(({ folder }) => cloudAllowed({ kind: 'folder', folder }, env)) }),
    'POST login': beginLogin,
    'POST login/cancel': () => dropLogin(),
    'POST look': async ({ access }) => {
      const { vault, known, changed, twins } = await idle().look({ access: wayInto(access) })
      return { vault, known, changed, twins }
    },
    'POST connect': connect,
    'POST password': async ({ password }) => {
      const found = idle()
      if (typeof password !== 'string') fail('invalid', 'a password is needed')
      if (!found.status().connected) fail('not_connected', 'no cloud is set up on this PC')
      await found.changePassword({ password })
      say('the password was changed')
    },
    'POST disconnect': async () => {
      dropLogin()
      preview = null
      const { passwordRemoved, accessRemoved } = await ready().disconnect()
      say(accessRemoved ? 'disconnected' : 'disconnected, and the keyring did not answer')
      lookAtStorage()
      return { passwordRemoved, accessRemoved }
    },
    'POST selection': body => {
      ready().setSelection(body)
      preview = null
    },
    'POST project': ({ id, folder, projectId }) => {
      if (typeof id !== 'string' || id === '' || !(projectId === undefined || projectId === null || typeof projectId === 'string')) fail('invalid', 'not a project')
      ready().setProject(id, { folder: folder ?? null, projectId: projectId ?? null })
      preview = null
    },
    'POST preview': ({ kind }) => {
      if (kind !== 'save' && kind !== 'fetch') fail('invalid', 'not a preview')
      const found = idle()
      if (!found.status().connected && kind === 'fetch') fail('not_connected', 'no cloud is set up on this PC')
      const mine = preview = { kind, at: null, threads: [], bytes: 0, notes: [], waits: false, error: null }
      found.preview(kind).then(({ threads, bytes, report }) => {
        if (preview === mine) preview = report.end === 'cancelled' ? null : { ...mine, at: Date.now(), threads, bytes, notes: describeWarnings(report, currentLanguage()), waits: somethingWaits(report), error: report.error && failure(report.error) }
      }, error => {
        sayError('preview', error)
        if (preview === mine) preview = { ...mine, at: Date.now(), error: failure(codeOf(error)) }
      })
    },
    'POST run': ({ kind, threads, withoutBackup }) => {
      if (!RUNS.has(kind) || !(threads === undefined || threads === null || Array.isArray(threads) && threads.length > 0 && threads.every(id => typeof id === 'string'))) fail('invalid', 'not a run')
      if (!idle().status().connected) fail('not_connected', 'no cloud is set up on this PC')
      begin({ kind, threads, withoutBackup: withoutBackup === true })
    },
    'POST retry': () => {
      if (!engine && engineError && bridge) startEngine(bridge)
    },
    'POST pause': () => ready().pause(),
    'POST resume': () => {
      const found = ready()
      if (found.status().running) return found.resume()
      const open = found.unfinished()
      if (open) begin({ ...open, tries: 0 })
    },
    // Not waited for: the window sees it end.
    'POST cancel': () => {
      const found = ready()
      if (found.status().running) void found.cancel()
      else found.forgetUnfinished()
    },
  }

  // ---- the web server ----

  /** A body that is JSON, null for none, undefined for anything else. */
  const readBody = req => new Promise(resolve => {
    // Joined before it is read as text: a chunk can end in the middle of a letter.
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size <= MAX_BODY) return chunks.push(chunk)
      resolve(undefined)
      req.destroy()
    })
    req.on('end', () => {
      try {
        resolve(size === 0 ? null : JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        resolve(undefined)
      }
    })
    req.on('error', () => resolve(undefined))
  })

  async function serve(req, res) {
    const { origin } = req.headers
    if (!loopbackHost(req.headers.host) || !windowOrigin(origin, env)) return void res.writeHead(403).end()
    // A page that opens this address or puts it into an image sends no Origin. The window only ever asks with fetch.
    if (!['cors', undefined].includes(req.headers['sec-fetch-mode']) || req.headers['sec-fetch-site'] === 'same-origin') return void res.writeHead(403).end()
    const headers = { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': origin ?? WINDOW, 'Access-Control-Allow-Private-Network': 'true', Vary: 'Origin' }
    if (req.method === 'OPTIONS') return void res.writeHead(204, { ...headers, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type' }).end()
    const send = (status, payload) => void res.writeHead(status, { ...headers, 'Content-Type': 'application/json' }).end(JSON.stringify(payload))
    const refuse = (status, code) => {
      const { code: error, text } = failure(code)
      send(status, { ok: false, error, text })
    }
    const [at, query] = (req.url ?? '/').split('?')
    const name = at.startsWith(PREFIX) ? at.slice(PREFIX.length) : ''
    const route = Object.hasOwn(routes, `${req.method} ${name}`) ? routes[`${req.method} ${name}`] : null
    if (!route) return send(['GET', 'POST'].some(method => Object.hasOwn(routes, `${method} ${name}`)) ? 405 : 404, { ok: false, error: 'not-found' })
    const body = req.method === 'POST' ? await readBody(req) : null
    if (body === undefined || body !== null && (typeof body !== 'object' || Array.isArray(body))) return refuse(400, 'invalid')
    setLanguage(new URLSearchParams(query ?? '').get('language'))
    try {
      send(200, { ok: true, ...await route(body ?? {}) })
    } catch (error) {
      const code = codeOf(error)
      if (!isSaid(code)) sayError(name, error)
      refuse(error?.status ?? (code === 'invalid' ? 400 : isSaid(code) ? 409 : 500), code)
    }
  }

  function open() {
    if (server) return
    let port
    try {
      port = deps.port ?? servicePort('cloudSync', env)
    } catch (error) {
      // An unusable VOID_PORT_BASE stops the service instead of reaching for the user's own port.
      return say(`not started: ${error.message}`)
    }
    // This runs inside the server of the app: nothing that goes wrong here may end it.
    const mine = server = http.createServer((req, res) => void serve(req, res).catch(error => {
      sayError('request', error)
      if (!res.headersSent) res.writeHead(500)
      res.end()
    }))
    mine.once('listening', () => {
      if (server !== mine) return
      // The other Void Code that had the port may have been told to switch it off.
      if (!enabled()) return void close()
      holdsPort = true
      say(`answers on port ${mine.address().port}`)
      follow()
    })
    // Neither the port nor a window that keeps its connection open holds up the end of Void Code.
    mine.on('connection', socket => socket.unref())
    mine.listen(port, '127.0.0.1')
    mine.unref()
    waitForPort(mine, port, { retryMs: deps.retryMs, onBusy: error => say(`port ${port} is not free (${error?.code}); waiting for it`) })
  }

  let closing = Promise.resolve()
  function close() {
    const old = server
    if (!old) return closing
    round++
    clearTimeout(timer)
    server = bridge = engineError = null
    holdsPort = false
    dropLogin()
    // The port last: whoever waits for it opens the same notes.
    closing = stopEngine().then(() => new Promise(resolve => {
      old.close(() => resolve())
      old.closeAllConnections()
    }))
    return closing
  }

  /** Puts the switch into effect, whatever it was before. */
  let settling = Promise.resolve()
  const settle = () => settling = settling.then(async () => {
    if (enabled()) open()
    else await close()
  }).catch(error => sayError('switch', error))

  return {
    settle,
    /** For the extension's checks: null while it is off. */
    status: () => server ? view() : null,
    /** For tests. */
    address: () => holdsPort ? server?.address() : null,
    close: () => settling = settling.then(close),
  }
}
