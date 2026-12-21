// Which data folder and profile Void Code uses, decided before anything of the app runs (void/apply-dist.mjs puts
// this first into boot.cjs). Void Code has its own: ~/.void and %APPDATA%\void-code. Earlier versions used T3 Code's
// (~/.t3, %APPDATA%\t3code-v2); data of an earlier Void Code there is taken along once by move.cjs, which then runs
// instead of the app. A real T3 Code's data is never touched.
//
// Everything here is synchronous and quick: it runs at every start, also for a second start of a running app.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const near = name => require(`./${path.basename(__filename).startsWith('void-') ? 'void-' : ''}${name}.cjs`)
const { samePath, isInside, DATABASES } = near('move-paths')
const { markStarted, readPointer } = near('move-journal')
const { holdsData, releaseData, signData, takeData, whoHasData } = near('move-running')

const PROFILE = 'void-code'
const OLD_PROFILE = 't3code-v2'
const RETRY_MS = 12 * 60 * 60 * 1000
/** So often in a row the mover is entered for the same move; the last time it only takes everything back. */
const MAX_ENTRIES = 3

const absolute = value => (value && path.isAbsolute(value) ? value : null)

/** The data folder: VOIDCODE_HOME, else ~/.void. The same rule as voidHome() in void/extensions/runtime.mjs. */
const voidHome = (env = process.env, home = os.homedir()) => absolute(env.VOIDCODE_HOME) ?? path.join(home, '.void')

/** The app writes its version into the data folder at every start; a T3 Code there since then would have its own in it. */
const isVoidVersion = text => /-void\.\d+$/.test((text ?? '').trim())

const read = file => {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}
const exists = file => fs.existsSync(file)
const list = dir => {
  try {
    return fs.readdirSync(dir)
  } catch {
    return []
  }
}

/** By the environment, not by Electron: app.getPath('appData') is the real folder even in a test copy. */
function folders(env = process.env, home = os.homedir()) {
  const xdg = (name, ...usual) => absolute(env[name]) ?? path.join(home, ...usual)
  if (process.platform === 'win32') {
    return { appData: absolute(env.APPDATA) ?? path.join(home, 'AppData', 'Roaming'), localAppData: absolute(env.LOCALAPPDATA) ?? path.join(home, 'AppData', 'Local') }
  }
  if (process.platform === 'darwin') return { appData: path.join(home, 'Library', 'Application Support'), localAppData: path.join(home, 'Library', 'Application Support') }
  return { appData: xdg('XDG_CONFIG_HOME', '.config'), localAppData: xdg('XDG_STATE_HOME', '.local', 'state') }
}

/**
 * A copy of the app for a test (VOID_PORT_BASE) moves nothing, unless the test is about the move: VOID_MOVE_TEST=1
 * with every folder inside VOID_MOVE_TEST_ROOT.
 */
function testAllows(env, places) {
  if (!env.VOID_PORT_BASE && !env.VOID_MOVE_TEST) return true
  const root = absolute(env.VOID_MOVE_TEST_ROOT)
  if (!env.VOID_MOVE_TEST || !root) return false
  return [...places, absolute(env.CLAUDE_CONFIG_DIR), absolute(env.CODEX_HOME)].every(p => p === null || isInside(root, p))
}

/**
 * While the move is unfinished an app may run on the old or half-moved folders. Then nothing may move, and a second
 * start (a click, a link, the browser after a sign-in) has to end up with the same folder and profile: that is how
 * Electron finds the running app and hands the click over. holder() tells who has the data, see move-running.cjs.
 *
 * The decision. Returns { moving, reason, home, legacy, env, ask, custom, shared, retry }: `env` is what this run
 * needs besides, `ask` that the user has to say whose data it is, `retry` what a finished move left to do.
 * replaced() tells whether an installer of ours replaced an earlier Void Code; it asks the registry, so only when
 * that matters.
 */
function decide(facts) {
  const { env, home, appData, localAppData, read, exists, argv = [], list = () => [], pointer = null, replaced = () => false, holder = () => null, now = Date.now() } = facts
  const own = voidHome(env, home)
  const usual = path.join(home, '.t3')
  const legacy = absolute(env.T3CODE_HOME) ?? usual
  const hasData = dir => DATABASES.some(name => exists(path.join(dir, 'userdata', name)))
  const finished = ['committed', 'done'].includes(pointer?.state)
  const stay = (reason, more = {}) => ({
    moving: false, reason, home: more.env?.VOIDCODE_HOME ?? own, legacy: null, env: {}, ask: false, custom: false, shared: false,
    retry: {
      leftovers: finished && Boolean(pointer.leftovers?.length) && now >= (pointer.leftoversAt ?? 0) && samePath(pointer.to, own),
      jobs: finished && (Boolean(pointer.pending?.length) && now >= (pointer.retryAt ?? 0) || Boolean(pointer.purgeAfter) && now >= pointer.purgeAfter),
    },
    ...more,
  })
  const idle = { retry: { leftovers: false, jobs: false } }

  if (argv.includes('--version')) return stay('version', idle)
  if (!testAllows(env, [home, appData, localAppData, legacy, own])) return stay('test-copy', idle)

  const who = finished ? null : holder()
  // The window of the move comes forward, or this start becomes it when that one is gone.
  if (who?.kind === 'steps') return { ...stay('resume', idle), moving: true, legacy: pointer?.from ?? legacy, custom: pointer?.mode === 'custom' }
  if (who) {
    const where = who.VOIDCODE_HOME ? { VOIDCODE_HOME: who.VOIDCODE_HOME, VOIDCODE_PROFILE: who.VOIDCODE_PROFILE }
      : pointer?.state === 'running' ? whereDataIs(pointer, { appData, exists }) : { VOIDCODE_HOME: legacy, VOIDCODE_PROFILE: OLD_PROFILE }
    // Somebody who names another folder wants that one.
    const other = !env.VOID_MOVE_SKIP && absolute(env.VOIDCODE_HOME) && !samePath(env.VOIDCODE_HOME, where.VOIDCODE_HOME)
    return other ? stay('own-home', idle) : stay('app-runs', { env: where, legacy: samePath(where.VOIDCODE_HOME, legacy) ? legacy : null, ...idle })
  }
  // Set by the mover for the start right after it (its `env` already says where the data is).
  if (env.VOID_MOVE_SKIP) {
    if (isWhole(pointer, own, exists)) return stay('after-mover', { legacy: samePath(own, legacy) ? legacy : null, ...idle })
    // Another start was quicker and moved on in between.
    return decide({ ...facts, env: withoutMover(env) })
  }

  if (pointer?.state === 'running') {
    // Only on data that fits together: a way back that was cut off has the paths of one folder and the files of the other.
    const lately = pointer.usable && (pointer.entries ?? 0) >= MAX_ENTRIES && now - (pointer.enteredAt ?? 0) < RETRY_MS
    if (lately) return stay('gave-up', { env: whereDataIs(pointer, { appData, exists }), legacy: pointer.from, ...idle })
    return { ...stay('resume', idle), moving: true, legacy: pointer.from, custom: pointer.mode === 'custom' }
  }
  if (absolute(env.VOIDCODE_HOME)) return stay('own-home')
  if (hasData(own)) return stay('has-data')
  // Windows hands a new user variable only to programs started later, and writing it can be forbidden.
  if (finished && pointer.mode === 'custom' && hasData(pointer.from)) return stay('custom-home', { env: { VOIDCODE_HOME: pointer.from } })
  if (!hasData(legacy)) return stay('fresh')
  if (pointer?.state === 'declined' && samePath(pointer.from, legacy)) return stay('declined', idle)

  const ours = isVoidVersion(read(path.join(legacy, 'userdata', 'desktop-last-started-version')))
  // The installer's sign speaks for the data of that time. Once that was moved, what is there now is T3 Code's own.
  if (!ours && (finished || !replaced())) return stay('t3', idle)
  if (pointer?.state === 'rolledback' && samePath(pointer.from, legacy) && (pointer.failures ?? 0) >= MAX_ENTRIES && now - (pointer.failedAt ?? 0) < RETRY_MS) {
    return stay('failed-lately', { env: { VOIDCODE_HOME: legacy, VOIDCODE_PROFILE: OLD_PROFILE }, legacy, ...idle })
  }
  const shared = list(path.join(legacy, 'runtime', 'versions')).length > 0
  return { ...stay('move', idle), moving: true, legacy, ask: !ours || shared, shared, custom: !samePath(legacy, usual) }
}

/** Without the folders the mover named for one start: taken for the user's own choice they would open an empty app there. */
const withoutMover = ({ VOID_MOVE_SKIP: _, VOIDCODE_HOME: _home, VOIDCODE_PROFILE: _profile, ...rest }) => rest

/** Whether the data lies in this folder and fits together, so an app may use it there before the move is through. */
const isWhole = (pointer, dir, there = exists) =>
  !['committed', 'done'].includes(pointer?.state) && (pointer?.state !== 'running' || Boolean(pointer.usable)) && DATABASES.some(name => there(path.join(dir, 'userdata', name)))

/** What move-steps.cjs needs to know for a decision to move. */
function planFor({ legacy, custom, shared, home: to }, { home = os.homedir(), places = folders(), newExe, appVersion }) {
  return {
    version: 1, mode: custom ? 'custom' : 'move', home, from: legacy, to: custom ? legacy : to, shared: Boolean(shared), ...places,
    profileFrom: path.join(places.appData, OLD_PROFILE), profileTo: path.join(places.appData, PROFILE), newExe, appVersion,
  }
}

/** In the middle of a move: the folders that hold the data right now, as environment for the app. */
function whereDataIs(pointer, { appData = folders().appData, exists: there = exists } = {}) {
  const hasData = dir => DATABASES.some(name => there(path.join(dir, 'userdata', name)))
  const home = hasData(pointer.to) ? pointer.to : hasData(pointer.from) ? pointer.from : null
  // The old profile is renamed after the data folder: while it is there it is the one in use.
  const profile = [OLD_PROFILE, PROFILE].find(name => there(path.join(appData, name, 'Local State')))
  return { ...(home ? { VOIDCODE_HOME: home } : {}), ...(profile ? { VOIDCODE_PROFILE: profile } : {}) }
}

// Settings that T3 Code's own code reads under these names. A T3 Code on the same PC may have them for the whole
// account, and a thread started from T3 Code hands them down; they are not meant for this app.
const T3_ONLY = ['BOOTSTRAP_FD', 'MODE', 'NO_BROWSER', 'DESKTOP_WS_URL', 'CLI_PATH', 'THREAD_ID', 'DESKTOP_HOST_SCOPE', 'DESKTOP_CLI_LAUNCHER']
const OURS_TOO = ['PORT', 'HOST', 'LAN', 'DESKTOP_LAN_HOST', 'DESKTOP_HTTPS_ENDPOINTS', 'TAILSCALE_SERVE', 'TAILSCALE_SERVE_PORT', 'TRACE_FILE', 'WORKFLOWS', 'DISABLE_AUTO_UPDATE', 'DESKTOP_APP_USER_MODEL_ID']

/** The same settings for Void Code are named VOIDCODE_… . T3CODE_HOME stays: nothing here reads it for itself. */
function cleanEnvironment(env) {
  for (const name of [...T3_ONLY, ...OURS_TOO]) delete env[`T3CODE_${name}`]
  for (const name of OURS_TOO) if (env[`VOIDCODE_${name}`]) env[`T3CODE_${name}`] = env[`VOIDCODE_${name}`]
}

/**
 * A start on the old folders (the move failed) is meant for that one start. The app hands its environment on to its
 * update and its own restart; without this they would stay on the old folders for good.
 */
function dropFallback(env, home = os.homedir()) {
  // Half-moved data can also be in the new folder and even have the new profile; naming those is as good as naming none.
  if (env.VOID_MOVE_SKIP || ![OLD_PROFILE, PROFILE].includes(env.VOIDCODE_PROFILE)) return
  if ([absolute(env.T3CODE_HOME) ?? path.join(home, '.t3'), path.join(home, '.void')].some(dir => samePath(env.VOIDCODE_HOME, dir))) delete env.VOIDCODE_HOME
  delete env.VOIDCODE_PROFILE
}

/** decide() with this computer's answers. */
function decideNow(env = process.env, home = os.homedir()) {
  const places = folders(env, home)
  return decide({
    env, home, ...places, read, exists, list, argv: process.argv, pointer: readPointer(places.localAppData),
    holder: () => whoHasData(places.localAppData),
    replaced: () => env.VOID_MOVE_TEST || process.platform !== 'win32'
      ? Boolean(near('move-system').replacedInstall())
      : require('node:child_process').spawnSync(path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'), ['query', 'HKCU\\Software\\Void Code', '/v', 'ReplacedInstall'], { windowsHide: true, stdio: 'ignore', timeout: 5000 }).status === 0,
  })
}

const steps = path.join(__dirname, `${path.basename(__filename).startsWith('void-') ? 'void-' : ''}move-steps.cjs`)
const asNode = () => ({ ...process.env, ELECTRON_RUN_AS_NODE: '1' })

/** What a finished move left: folders that were in use now, before the server starts; the rest beside the app. */
function retry({ retry: due }, { localAppData }) {
  const { spawn, spawnSync } = require('node:child_process')
  // At most every 12 hours and only while something is left. It finds the app running by its lock and then does nothing.
  if (due.leftovers) spawnSync(process.execPath, [steps, 'leftovers', localAppData], { env: asNode(), cwd: os.homedir(), windowsHide: true, stdio: 'ignore', timeout: 60_000 })
  if (!due.jobs) return
  const { app, shell } = require('electron')
  app.whenReady().then(() => {
    // The start itself comes first.
    setTimeout(() => {
      try {
        near('move-shortcuts').finishShortcuts({ app, shell, localAppData })
      } catch (error) {
        console.error('[void] move, shortcuts:', error)
      }
      const child = spawn(process.execPath, [steps, 'later', localAppData], { env: asNode(), cwd: os.homedir(), windowsHide: true, stdio: 'ignore', detached: true })
      child.on('error', error => console.error('[void] move, later:', error))
      child.unref()
    }, 20_000).unref()
  })
}

/** decideNow() that never throws. */
function decideSafely() {
  try {
    return decideNow()
  } catch (error) {
    // Never an empty app beside full folders: when this cannot be decided, an earlier Void Code's data is used in place.
    console.error('[void] data folder:', error)
    const legacy = absolute(process.env.T3CODE_HOME) ?? path.join(os.homedir(), '.t3')
    const ours = isVoidVersion(read(path.join(legacy, 'userdata', 'desktop-last-started-version')))
    const empty = !DATABASES.some(name => exists(path.join(voidHome(), 'userdata', name)))
    return { moving: false, reason: 'error', legacy: null, env: ours && empty ? { VOIDCODE_HOME: legacy, VOIDCODE_PROFILE: OLD_PROFILE } : {}, retry: {} }
  }
}

/** Decisions to run on folders the move has not finished with; for that the app has to hold the data (move-running.cjs). */
const onOldPlaces = ({ reason, env }) => ['after-mover', 'gave-up', 'failed-lately'].includes(reason) || (reason === 'error' && Boolean(env.VOIDCODE_HOME))

const noteOf = env => ({ kind: 'app', VOIDCODE_HOME: voidHome(env), VOIDCODE_PROFILE: env.VOIDCODE_PROFILE || PROFILE })

/** Decides, and when that means the old folders takes the data first and then looks again: somebody may have been quicker. */
function decideAndHold({ localAppData }) {
  let decision = decideSafely()
  for (let n = 0; n < 5 && onOldPlaces(decision) && !holdsData(); n++) {
    try {
      if (takeData(localAppData, 500)) signData(localAppData, noteOf({ ...process.env, ...decision.env }))
    } catch (error) {
      // The steps cannot take it either then and do not start.
      console.error('[void] move, lock:', error)
      break
    }
    decision = decideSafely()
  }
  if (!onOldPlaces(decision)) releaseData()
  else if (holdsData()) {
    try {
      signData(localAppData, noteOf({ ...process.env, ...decision.env }))
    } catch (error) {
      console.error('[void] move, lock:', error)
    }
  }
  return decision
}

/**
 * This start wants to hand over to the app that has the data. Normally it ends a moment later. If that app was just
 * ending, this one is the app now and takes the data over. Should the steps get it first, it starts again behind them.
 */
function followHolder({ localAppData }) {
  const timer = setInterval(() => {
    try {
      if (takeData(localAppData)) {
        if (isWhole(readPointer(localAppData), voidHome())) {
          clearInterval(timer)
          return signData(localAppData, noteOf(process.env))
        }
      } else if (whoHasData(localAppData)?.kind !== 'steps') return
      clearInterval(timer)
      releaseData()
      for (const name of ['VOIDCODE_HOME', 'VOIDCODE_PROFILE']) delete process.env[name]
      const { app } = require('electron')
      app.relaunch()
      app.exit(0)
    } catch (error) {
      console.error('[void] move, lock:', error)
    }
  }, 250)
  timer.unref()
}

function start() {
  const places = folders()
  cleanEnvironment(process.env)
  dropFallback(process.env)
  const decision = decideAndHold(places)
  // Only for this start: an update or a thread started from here must not inherit it.
  if (process.env.VOID_MOVE_SKIP) {
    const names = decision.reason === 'after-mover' ? ['VOID_MOVE_SKIP'] : ['VOID_MOVE_SKIP', 'VOIDCODE_HOME', 'VOIDCODE_PROFILE']
    for (const name of names) delete process.env[name]
  }
  Object.assign(process.env, decision.env)
  if (decision.reason === 'app-runs') followHolder(places)
  if (decision.reason === 'gave-up') {
    try {
      markStarted(readPointer(places.localAppData))
    } catch (error) {
      console.error('[void] move:', error)
    }
  }
  if (!decision.moving) {
    try {
      retry(decision, places)
    } catch (error) {
      console.error('[void] move:', error)
    }
  }
  return decision
}

// Only in Electron's main process: tests and the desktop features' own copies just want the functions.
const decision = process.versions.electron && process.type === 'browser' ? start() : { moving: false, legacy: null }

module.exports = {
  voidHome, decide, decideNow, planFor, folders, whereDataIs, cleanEnvironment, dropFallback, testAllows, decision,
  profileName: process.env.VOIDCODE_PROFILE || PROFILE, moving: decision.moving, legacy: decision.legacy,
  PROFILE, OLD_PROFILE, MAX_ENTRIES,
}
