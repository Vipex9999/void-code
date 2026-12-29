// Void Code Telegram: presence, loaded into the desktop app's main process (see apply-dist.mjs).
//
// Whether the user sits at this PC decides whether a question from a thread goes to Telegram ("only when you are
// away"). Only the main process can see that: Windows' idle time, the lock screen, sleep. Every 5 s this module
// tells the Telegram service (127.0.0.1:24863) the idle time and the lock state; events (lock, unlock, sleep,
// wake, quit, Windows shutdown) go out at once.
//
// On Linux it depends on the desktop. The lock comes from its screen saver service, asked with every report (no event).
// The idle time comes from X11 and from some Wayland desktops; where nobody gives it, Electron always says 0. So as long as
// this session has never seen another number, what counts is how long no window of Void Code was in front: the report
// says so ("byWindow"), and the settings page tells the user. A shutdown closes the app like a quit.
//
// Quit and Windows shutdown matter most: Void Code's server is killed with the app, so the service can only send
// "💤 Void Code beendet" while it still runs. The event is posted the moment Electron says it is quitting, and the
// service has about 2 s to get the line out. Nothing here delays the quit (T3 owns before-quit).
//
// The answer to each report says whether to keep the PC awake (powerSaveBlocker 'prevent-app-suspension': the
// screen may turn off, the PC does not sleep) – only while a thread runs, the user is away and the option is on.
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')

// The service's port: 24863, or the one of a test copy's own block (VOID_PORT_BASE, void/extensions/ports.mjs). A
// block that is not usable leaves presence off rather than reporting to the service of the user's own app.
const PORT = (() => {
  const raw = process.env.VOID_PORT_BASE
  if (raw === undefined || raw === '') return 24863
  const base = Number(raw)
  return Number.isInteger(base) && base >= 1024 && base <= 65500 && base !== 24860 ? base + 3 : null
})()
// Void Code's data folder: void/desktop/home.cjs, which apply-dist.mjs puts next to this file in the app; in the source
// it is two folders up.
const { voidHome } = (() => {
  try {
    return require('./void-home.cjs')
  } catch (error) {
    if (error?.code !== 'MODULE_NOT_FOUND') throw error
    return require('../../desktop/home.cjs')
  }
})()
const TOKEN_FILE = path.join(voidHome(), 'void', 'telegram', 'token')
/** Seconds without input after which Windows reports "idle" (the service decides "away" from the number). */
const IDLE_THRESHOLD_S = 180

/**
 * @param {object} deps
 * @param {any} deps.electron                 { app, powerMonitor, powerSaveBlocker }
 * @param {string} [deps.platform]
 * @param {() => number} [deps.now]
 * @param {number|null} [deps.port]
 * @param {string} [deps.tokenFile]           written by the service each start (only the instance that polls)
 * @param {number} [deps.intervalMs]
 * @param {number} [deps.quitBudgetMs]        how long a quit report may take
 * @param {number} [deps.timeoutMs]           for regular reports
 * @param {(line: string) => void} [deps.log]
 */
function createPresence({
  electron,
  platform = process.platform,
  now = Date.now,
  port = PORT,
  tokenFile = TOKEN_FILE,
  intervalMs = 5000,
  quitBudgetMs = 2000,
  timeoutMs = 4000,
  log = line => console.error(`[void] telegram presence: ${line}`),
} = {}) {
  const { app, powerMonitor, powerSaveBlocker } = electron
  let timer = null
  let started = false
  let quitting = false
  let blockerId = null
  let lastError = null
  const cleanups = []
  let idleKnown = platform !== 'linux'
  let inFrontAt = now()

  function windowInFront() {
    try {
      return Boolean(electron.BrowserWindow?.getFocusedWindow?.())
    } catch {
      return false
    }
  }

  function readToken() {
    try {
      const token = fs.readFileSync(tokenFile, 'utf8').trim()
      return token || null
    } catch {
      return null
    }
  }

  /** Posts one report; resolves with the answer or null (service not running, extension off: both are normal). */
  function send(body, ms = timeoutMs) {
    const token = readToken()
    if (!token || !port) return Promise.resolve(null)
    const data = JSON.stringify({ ...body, ts: Date.now() })
    return new Promise(resolve => {
      let done = false
      const finish = value => {
        if (done) return
        done = true
        clearTimeout(deadline)
        resolve(value)
      }
      const req = http.request(
        { host: '127.0.0.1', port, path: '/v1/telegram/presence', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), 'x-void-token': token } },
        res => {
          let text = ''
          res.setEncoding('utf8')
          res.on('data', chunk => {
            if (text.length < 4096) text += chunk
          })
          res.on('end', () => {
            if (res.statusCode !== 200) return finish(null)
            try {
              finish(JSON.parse(text))
            } catch {
              finish(null)
            }
          })
          res.on('error', () => finish(null))
        },
      )
      const deadline = setTimeout(() => {
        req.destroy()
        finish(null)
      }, ms)
      req.on('error', error => {
        // Log a failure once, not every 5 s while the service is simply not there.
        if (lastError !== error.code) log(`report failed (${error.code ?? error.message})`)
        lastError = error.code
        finish(null)
      })
      req.end(data)
    })
  }

  function snapshot() {
    let idleSec = 0
    let state = 'unknown'
    try {
      idleSec = Number(powerMonitor.getSystemIdleTime()) || 0
    } catch {}
    try {
      state = String(powerMonitor.getSystemIdleState(IDLE_THRESHOLD_S))
    } catch {}
    if (idleSec > 0) idleKnown = true
    if (idleKnown) return { idleSec, state, locked: state === 'locked' }
    if (windowInFront()) inFrontAt = now()
    return { idleSec: Math.max(0, Math.round((now() - inFrontAt) / 1000)), state, locked: state === 'locked', byWindow: true }
  }

  function setKeepAwake(on) {
    try {
      if (on && blockerId === null) blockerId = powerSaveBlocker.start('prevent-app-suspension')
      else if (!on && blockerId !== null) {
        powerSaveBlocker.stop(blockerId)
        blockerId = null
      }
    } catch (error) {
      log(`keep awake failed (${error?.message ?? error})`)
    }
  }

  async function report() {
    if (quitting) return null
    const answer = await send(snapshot())
    if (answer && typeof answer.keepAwake === 'boolean') setKeepAwake(answer.keepAwake)
    else if (!answer) setKeepAwake(false) // nobody to answer: never keep the PC awake on a guess
    lastError = answer ? null : lastError
    return answer
  }

  function event(name, ms) {
    return send({ event: name }, ms).then(answer => {
      if (answer && typeof answer.keepAwake === 'boolean') setKeepAwake(answer.keepAwake)
      return answer
    })
  }

  function on(emitter, name, fn) {
    emitter.on(name, fn)
    cleanups.push(() => emitter.removeListener?.(name, fn))
  }

  /** Quit or Windows shutdown: one report, never twice, within the budget; the blocker goes at once. */
  function quit(reason) {
    if (quitting) return Promise.resolve(null)
    quitting = true
    if (timer) clearInterval(timer)
    timer = null
    setKeepAwake(false)
    return send({ event: reason }, quitBudgetMs)
  }

  return {
    start() {
      if (started || !port) return
      started = true
      on(powerMonitor, 'lock-screen', () => void event('lock'))
      on(powerMonitor, 'unlock-screen', () => void event('unlock'))
      // Sleep: the service sends "💤 PC schläft" in the moment Windows gives before it sleeps.
      on(powerMonitor, 'suspend', () => void event('suspend', quitBudgetMs))
      on(powerMonitor, 'resume', () => void event('resume'))
      on(app, 'before-quit', () => void quit('quit'))
      // Windows ends the session (shutdown, sign-out): Electron says so per window, not on powerMonitor.
      const watchWindow = (_event, win) => {
        win?.on?.('session-end', () => void quit('session-end'))
      }
      on(app, 'browser-window-created', watchWindow)
      try {
        for (const win of electron.BrowserWindow?.getAllWindows?.() ?? []) watchWindow(null, win)
      } catch {}
      timer = setInterval(() => void report(), intervalMs)
      timer.unref?.()
      void report()
    },
    stop() {
      if (timer) clearInterval(timer)
      timer = null
      for (const fn of cleanups.splice(0)) fn()
      setKeepAwake(false)
      started = false
    },
    report,
    quit,
    get keepAwake() {
      return blockerId !== null
    },
  }
}

module.exports = { createPresence, PORT, TOKEN_FILE }

// Only inside Electron: tests require this file in plain Node to drive createPresence with a fake.
if ((process.platform === 'win32' || process.platform === 'linux') && PORT && process.versions.electron) {
  const electron = require('electron')
  // After the app's own start-up (the service needs a moment to write its token).
  electron.app.whenReady().then(() => setTimeout(() => createPresence({ electron }).start(), 1500))
}
