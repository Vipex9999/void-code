// The small window that takes an earlier Void Code's data to its new folder. It runs instead of the app (boot.cjs
// loads this file or main.cjs, never both): the move needs time, and nothing of the app may open the folders before.
//
// This file only shows and asks. The work is done by move-steps.cjs in a process of its own, so a crash of the one
// does not take the other with it. At the end the app starts again: in its new folder, or, when the move was taken
// back, for this one run on the old folder and the old profile.
const { app, BrowserWindow, dialog, shell } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const near = name => require(`./${path.basename(__filename).startsWith('void-') ? 'void-' : ''}${name}.cjs`)
const home = near('home')
const { backupRoot, createMove, markStarted, readJson, readPointer, updatePointer } = near('move-journal')
const { TEXTS, pickLanguage, reasonText } = near('move-texts')
const { finishShortcuts, APP_ID } = near('move-shortcuts')

const { localAppData } = home.folders()
const root = backupRoot(localAppData)
const steps = path.join(__dirname, `${path.basename(__filename).startsWith('void-') ? 'void-' : ''}move-steps.cjs`)
// No word from the steps for so long means they hang (a gigabyte copy on a slow drive takes minutes, not this).
const SILENCE_MS = 20 * 60 * 1000

let window = null
let texts = TEXTS.en
let ended = false

const log = text => {
  console.log(`[void] move: ${text}`)
  try {
    fs.appendFileSync(path.join(root, 'window.log'), `${new Date().toISOString()} ${text}\n`)
  } catch {}
}

/** Starts the app again and ends this process. The new one inherits this environment. */
function restart(env = {}) {
  if (ended) return
  ended = true
  Object.assign(process.env, env)
  // --updated belongs to the installer's first start; what the user started it with stays.
  app.relaunch({ args: process.argv.slice(1).filter(arg => arg !== '--updated') })
  app.exit(0)
}

/** Whether an app may be started now: everything is moved or back, or what is half moved fits together. */
const startable = pointer => pointer?.state !== 'running' || Boolean(pointer.usable)

/** For one start on the folders that hold the data now, without coming back here. */
function restartWhereDataIs(pointer) {
  if (settled(pointer)) return restart()
  // Taken back, or not even begun: the old places. In the middle: wherever it stopped.
  let env = { VOIDCODE_HOME: home.decision.legacy ?? pointer?.from, VOIDCODE_PROFILE: home.OLD_PROFILE }
  if (pointer?.state === 'running') {
    env = home.whereDataIs(pointer)
    markStarted(pointer)
  }
  restart({ ...env, VOID_MOVE_SKIP: '1' })
}

// ---- the window ----

const page = () => `<!doctype html><html lang="${texts === TEXTS.de ? 'de' : 'en'}"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${texts.title}</title><style>
*{box-sizing:border-box;margin:0}
body{height:100vh;padding:30px 32px 26px;display:flex;flex-direction:column;background:#0f0f11;color:#ececee;
  font:14px/1.5 "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;user-select:none;cursor:default;-webkit-app-region:drag;border:1px solid #26262b}
h1{font-size:19px;font-weight:600;letter-spacing:-.01em;margin-bottom:8px}
p{color:#a0a0a8}
.now{margin-top:auto;display:flex;justify-content:space-between;gap:16px;font-size:13px;color:#d4d4d8}
.now span:last-child{color:#77777f;font-variant-numeric:tabular-nums}
.bar{margin-top:10px;height:4px;border-radius:2px;background:#26262b;overflow:hidden}
.bar i{display:block;height:100%;width:0;border-radius:2px;background:#e0a74e;transition:width .35s ease}
@media (prefers-reduced-motion:reduce){.bar i{transition:none}}
</style><h1>${texts.heading}</h1><p>${texts.intro}</p>
<div class="now" role="status" aria-live="polite"><span id="step"></span><span id="count"></span></div>
<div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-labelledby="step" id="bar"><i id="fill"></i></div>
<script>function show(step,count,part){document.getElementById("step").textContent=step;document.getElementById("count").textContent=count;
document.getElementById("fill").style.width=part+"%";document.getElementById("bar").setAttribute("aria-valuenow",part)}</script></html>`

/** Only shows how far it is; without it the move goes on just the same. */
async function openWindow() {
  if (window) return
  try {
    window = new BrowserWindow({
      width: 480, height: 236, show: false, frame: false, resizable: false, maximizable: false, fullscreenable: false, center: true,
      title: texts.title, backgroundColor: '#0f0f11', webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false, spellcheck: false },
    })
    // Closing it would leave the user without app and without a word; the move takes seconds.
    window.on('close', event => {
      if (!ended) event.preventDefault()
    })
    window.webContents.on('will-navigate', event => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.once('ready-to-show', () => window?.show())
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page())}`)
    window.show()
  } catch (error) {
    log(`window: ${error.message}`)
  }
}

function show({ step, index, count }) {
  if (!window || window.isDestroyed()) return
  const part = Math.round((index / count) * 100)
  const number = step === 'cleanup' || step === 'rollback' ? '' : `${index + 1} / ${count}`
  window.webContents.executeJavaScript(`show(${JSON.stringify(texts.steps[step] ?? '')},${JSON.stringify(number)},${part})`).catch(() => {})
  try {
    window.setProgressBar(part / 100)
  } catch {}
}

/** A native question. VOID_MOVE_TEST_ANSWER answers it in a test: the name of a button, e.g. move, empty, start. */
async function ask({ buttons, ...options }) {
  const names = Object.keys(buttons)
  const given = process.env.VOID_MOVE_TEST_ANSWER
  if (given) {
    const answer = given.split(',').find(name => names.includes(name)) ?? (names.includes('quit') ? 'quit' : names[0])
    log(`${options.message} -> ${answer}`)
    return answer
  }
  // A number no button has, to tell "closed" from an answer.
  const box = { title: texts.title, noLink: true, defaultId: 0, cancelId: names.length, ...options, buttons: Object.values(buttons) }
  const { response } = await (window && !window.isDestroyed() ? dialog.showMessageBox(window, box) : dialog.showMessageBox(box))
  return names[response] ?? null
}

// ---- the work ----

/** The steps that run right now. */
let working = null

/** Runs the steps; resolves with { code, error } when their process has ended, however that was. */
function runSteps(command, dir) {
  working = new Promise(resolve => {
    const child = spawn(process.execPath, [steps, command, path.join(dir, 'plan.json')], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, cwd: os.homedir(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    })
    const result = { code: null, error: null }
    let rest = ''
    let quiet = null
    const listen = () => {
      clearTimeout(quiet)
      quiet = setTimeout(() => {
        log('the steps hang, ending them')
        child.kill('SIGKILL')
      }, SILENCE_MS)
    }
    listen()
    child.stdout.setEncoding('utf8').on('data', chunk => {
      listen()
      const lines = (rest + chunk).split('\n')
      rest = lines.pop()
      for (const line of lines) {
        let event
        try {
          event = JSON.parse(line)
        } catch {
          continue
        }
        if (event.type === 'step') show(event)
        if (event.type === 'failed') {
          result.error = event
          show({ step: 'rollback', index: 1, count: 1 })
        }
      }
    })
    child.stderr.setEncoding('utf8').on('data', chunk => log(`steps: ${chunk.trim()}`))
    child.on('error', error => {
      result.error ??= { code: 'other', message: error.message }
      clearTimeout(quiet)
      resolve(result)
    })
    child.on('close', code => {
      clearTimeout(quiet)
      log(`steps ended with ${code}`)
      resolve({ ...result, code })
    })
  })
  return working
}

const settled = pointer => ['committed', 'done'].includes(pointer?.state)

async function main() {
  // Between this process' own decision and the lock another one may have finished the work.
  const decision = home.decideNow()
  if (!decision.moving) return restart()
  const { legacy } = decision
  const read = dir => readJson(path.join(dir, 'userdata', 'client-settings.json'))
  texts = TEXTS[pickLanguage(read(legacy) ?? read(decision.home), app.getLocale())]
  let pointer = readPointer(localAppData)

  if (decision.reason !== 'resume') {
    const shared = decision.shared || (process.platform === 'win32' && !decision.custom && near('move-system').serviceTask())
    const known = pointer?.answer === 'move' && pointer.from === legacy
    if ((decision.ask || shared) && !known) {
      const answer = await ask({
        type: 'question', message: texts.ask, detail: (decision.custom ? texts.askCustomDetail : texts.askDetail)(legacy), buttons: { move: texts.move, empty: texts.empty },
      })
      log(`asked whose data ${legacy} is: ${answer}`)
      // Closed without an answer: asked again at the next start, nothing is decided for the user.
      if (!answer) {
        ended = true
        return app.exit(0)
      }
      if (answer === 'empty') {
        updatePointer(localAppData, { state: 'declined', answer, from: legacy, to: decision.home })
        return restart()
      }
      updatePointer(localAppData, { answer, from: legacy })
    }
    decision.shared = shared
  } else decision.shared = Boolean(readJson(path.join(pointer?.dir ?? '', 'plan.json'))?.shared)

  let result
  for (let again = true; again; ) {
    again = false
    await openWindow()
    pointer = readPointer(localAppData)
    // Another one's steps, whose window is gone, may have finished it since.
    if (settled(pointer)) break
    if (pointer?.state !== 'running') {
      createMove(home.planFor(decision, { newExe: process.execPath, appVersion: app.getVersion() }))
      pointer = readPointer(localAppData)
    }
    // Counted before the work: a start that is cut off again and again ends by taking everything back.
    for (let entries = (pointer.entries ?? 0) + 1; ; entries++) {
      const { entries: before, enteredAt } = pointer
      pointer = updatePointer(localAppData, { entries, enteredAt: Date.now() })
      result = await runSteps(entries < home.MAX_ENTRIES ? 'run' : 'rollback', pointer.dir)
      // A test ends this process as well, like a power cut. Windows says 1 for a process killed that way, others nothing.
      if (process.env.VOID_MOVE_TEST_KILL && ![0, 3, 4, 5].includes(result.code)) return process.kill(process.pid, 'SIGKILL')
      if (result.code === 5) {
        // Nothing was tried, so it does not count.
        updatePointer(localAppData, { entries: before, enteredAt })
        // Another start was quicker and the app runs on the data: the next one hands this click over to it.
        if (!result.error) return restart()
        break
      }
      if ([0, 3, 4].includes(result.code) || entries >= home.MAX_ENTRIES) break
      log('the steps ended in the middle, going on with them')
    }
    pointer = readPointer(localAppData)
    if (settled(pointer)) break
    const reason = reasonText(texts, result.error)
    const rolledBack = pointer.state === 'rolledback'
    const detail = `${(rolledBack ? texts.failedDetail : startable(pointer) ? texts.stuckDetail : texts.halfDetail)(reason)}\n\n${texts.log(path.join(pointer.dir, 'move.log'))}`
    log(`not moved: ${JSON.stringify(result.error)}`)
    const answer = await ask({
      type: 'warning', message: texts.failed, detail,
      buttons: startable(pointer) ? { start: texts.start, ...(rolledBack ? { again: texts.again } : {}) } : { again: texts.again, quit: texts.quit },
    })
    if (!startable(pointer) && answer !== 'again') {
      ended = true
      return app.exit(0)
    }
    again = answer === 'again'
  }

  if (!settled(pointer)) return restartWhereDataIs(pointer)
  try {
    finishShortcuts({ app, shell, localAppData })
  } catch (error) {
    // Still in the list of what is to do: the app tries again.
    log(`links: ${error.message}`)
  }
  if (pointer.mode === 'custom') {
    process.env.VOIDCODE_HOME = pointer.from
    await ask({ type: 'info', message: texts.customTitle, detail: texts.custom(pointer.from), buttons: { ok: texts.ok } })
  }
  restart()
}

/** Whatever goes wrong here, the user gets an app with their data, but never on data that does not fit together. */
let crashes = 0
async function crashed(error) {
  log(`window crashed: ${error?.stack ?? error}`)
  if (ended || ++crashes > 1) return
  // Never beside the steps: the app would open folders that are just being moved.
  await working?.catch(() => {})
  let pointer = null
  try {
    pointer = readPointer(localAppData)
    if (!startable(pointer)) {
      const { code, error: reason } = await runSteps('rollback', pointer.dir)
      if (code === 5 && !reason) return restart()
      pointer = readPointer(localAppData)
    }
    if (startable(pointer)) return restartWhereDataIs(pointer)
  } catch (second) {
    log(`restart: ${second?.stack ?? second}`)
  }
  if (!process.env.VOID_MOVE_TEST_ANSWER) dialog.showErrorBox(texts.failed, `${texts.halfDetail(reasonText(texts, null))}\n\n${texts.log(path.join(root, 'window.log'))}`)
  ended = true
  app.exit(1)
}

process.on('uncaughtException', crashed)
process.on('unhandledRejection', crashed)
// Standing in a folder keeps Windows from renaming it, and a terminal may have started this one inside the data.
process.chdir(path.parse(process.execPath).root)
// An own folder for Electron, before anything asks for it: the usual one is the very target of the move.
fs.mkdirSync(path.join(root, 'window'), { recursive: true })
app.setPath('userData', path.join(root, 'window'))
if (process.platform === 'win32') app.setAppUserModelId(process.env.T3CODE_DESKTOP_APP_USER_MODEL_ID || APP_ID)
if (!app.requestSingleInstanceLock()) {
  // Started a second time (a click, a link) while the move runs: that window comes forward, this one touches nothing.
  ended = true
  app.exit(0)
} else {
  app.on('second-instance', () => {
    if (window && !window.isDestroyed()) {
      window.show()
      window.focus()
    }
  })
  app.on('window-all-closed', () => {})
  app.on('before-quit', event => {
    if (!ended) event.preventDefault()
  })
  app.whenReady().then(main).catch(crashed)
}
