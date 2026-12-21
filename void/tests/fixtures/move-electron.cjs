// Stands in for Electron and for boot.cjs, so the move's window (void/desktop/move.cjs) and the start decision
// (home.cjs) run as in the app, as real processes: node move-electron.cjs [arguments of the app]. It prints one JSON
// object per line: { type: 'relaunch', env, args } the app ended and wants to be started again (the test does that),
// { type: 'app', … } the app itself is up and stays until it is ended, { type: 'handed-over', to } another one with the
// same profile had the lock and got the arguments, { type: 'exit' } it ended without a new start.
// VOID_MOVE_TEST_SERVER_AFTER=<ms>: when the app's server takes its lock on the data folder. Without it: never.
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')

const DESKTOP = path.resolve(__dirname, '../../desktop')
const say = event => fs.writeSync(1, `${JSON.stringify(event)}\n`)
const ours = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(VOID|T3CODE_)/i.test(k)))
const never = new Promise(() => {})
const keep = []

let userData = null
let relaunch = null
const app = {
  relaunch: options => (relaunch = options),
  exit() {
    say(relaunch ? { type: 'relaunch', args: relaunch.args ?? process.argv.slice(1), env: ours() } : { type: 'exit' })
    process.exit(0)
  },
  setPath: (name, dir) => name === 'userData' && (userData = dir),
  // Electron's own: one per profile folder, dropped by the system when the process ends.
  requestSingleInstanceLock() {
    fs.mkdirSync(userData, { recursive: true })
    const db = new DatabaseSync(path.join(userData, 'instance.sqlite'))
    try {
      db.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE')
    } catch {
      db.close()
      return false
    }
    keep.push(db)
    return true
  },
  whenReady: () => Promise.resolve(),
  on: () => {},
  getLocale: () => 'en',
  getVersion: () => '0.1.16-void.9',
  setAppUserModelId: () => {},
}
class BrowserWindow {
  webContents = { on: () => {}, setWindowOpenHandler: () => {}, executeJavaScript: async () => {} }
  on() {}
  once() {}
  show() {}
  focus() {}
  setProgressBar() {}
  isDestroyed = () => false
  loadURL = async () => {}
}
const dialog = { showMessageBox: () => never, showErrorBox: (title, text) => say({ type: 'error-box', title, text }) }
const load = Module._load
Module._load = function (request, ...rest) {
  return request === 'electron' ? { app, BrowserWindow, dialog, shell: {} } : load.call(this, request, ...rest)
}
Object.defineProperty(process, 'versions', { value: { ...process.versions, electron: '44.0.0' } })
process.type = 'browser'
setInterval(() => {}, 1 << 30)

const home = require(path.join(DESKTOP, 'home.cjs'))
if (home.moving) require(path.join(DESKTOP, 'move.cjs'))
else {
  app.setPath('userData', path.join(process.env.APPDATA, home.profileName))
  const state = { reason: home.decision.reason, home: home.voidHome(), profile: home.profileName, args: process.argv.slice(2), pid: process.pid, env: ours() }
  if (!app.requestSingleInstanceLock()) {
    say({ type: 'handed-over', ...state })
    process.exit(0)
  }
  say({ type: 'app', ...state })
  const after = process.env.VOID_MOVE_TEST_SERVER_AFTER
  if (after) setTimeout(() => {
    const db = new DatabaseSync(path.join(home.voidHome(), 'userdata', 'server-owner.sqlite'))
    db.exec('BEGIN EXCLUSIVE')
    keep.push(db)
    say({ type: 'server' })
  }, Number(after))
}
