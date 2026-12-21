// The Windows links (void/desktop/links.cjs): voidcode:// is Void Code's own, t3code:// only while a sign-in waits for
// the browser, and what was there comes back. With a stand-in for Electron and for the registry; the real one is never
// touched, on any system.
//   node --test void/tests/links.test.mjs
import { home, voidHome } from './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const LINKS = path.join(import.meta.dirname, '..', 'desktop', 'links.cjs')
const { installLinks, commandIn } = require(LINKS)

const OPEN = 'clerk:oauth-transport:open'
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const quoted = text => text.replace(/[\\"]/g, '\\$&')

/** A computer: who has which link (exe per scheme, plus values only a full copy keeps), and the installed programs. */
function computer() {
  const dir = fs.mkdtempSync(path.join(home, 'Jörg pc-'))
  const program = name => {
    const file = path.join(dir, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '')
    return file
  }
  const pc = {
    dir,
    folder: path.join(dir, 'links'),
    void: program('void-code/Void Code.exe'),
    t3: program('t3/T3 Code (Beta).exe'),
    links: new Map(),
    history: [],
    program,
  }
  const own = (scheme, exe, extra) => (exe ? pc.links.set(scheme, { exe, extra }) : pc.links.delete(scheme), pc.history.push([scheme, exe ?? null]))
  pc.own = own
  pc.owner = scheme => pc.links.get(scheme)?.exe ?? null
  pc.registry = {
    export(scheme, file) {
      const link = pc.links.get(scheme)
      if (!link) return null
      const text = `Windows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\Software\\Classes\\${scheme}]\r\n"URL Protocol"=""\r\n@="${link.extra ?? 'URL'}"\r\n\r\n[HKEY_CURRENT_USER\\Software\\Classes\\${scheme}\\shell\\open\\command]\r\n@="${quoted(`"${link.exe}" "%1"`)}"\r\n\r\n`
      fs.writeFileSync(file, text)
      return text
    },
    import(file) {
      const text = fs.readFileSync(file, 'utf8')
      own('t3code', commandIn(text).exe, /^@="(URL|[^"\\]*)"/m.exec(text)[1])
    },
  }
  return pc
}

/** One start of Void Code on that computer. `lock` false: another one is running already. */
function start(pc, { exe = pc.void, lock = true, claimMs = 60_000, open = async () => 'done', info } = {}) {
  const handlers = new Map()
  const events = new Map()
  const boxes = []
  const log = []
  const app = {
    setAsDefaultProtocolClient: (scheme, target = exe) => (pc.own(scheme, target), true),
    removeAsDefaultProtocolClient: (scheme, target = exe) => (pc.owner(scheme) === target ? (pc.own(scheme, null), true) : false),
    isDefaultProtocolClient: (scheme, target = exe) => pc.owner(scheme) === target,
    getApplicationInfoForProtocol: info ?? (async () => (pc.owner('t3code') ? { path: pc.owner('t3code'), name: 'App' } : Promise.reject(new Error('none')))),
    requestSingleInstanceLock: () => lock,
    whenReady: async () => {},
    getLocale: () => 'de',
    on: (name, fn) => events.set(name, fn),
  }
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn) }
  installLinks({ app, ipcMain, folder: pc.folder, registry: pc.registry, exe, claimMs, env: { LOCALAPPDATA: pc.dir }, dialog: { showMessageBox: async o => void boxes.push(o) }, log: line => log.push(line) })
  // What the app does at its start: the sign-in library claims its link and registers its channels.
  const got = app.requestSingleInstanceLock()
  app.setAsDefaultProtocolClient('t3code')
  ipcMain.handle(OPEN, open)
  return { app, got, boxes, log, signIn: url => handlers.get(OPEN)({}, url), quit: () => events.get('will-quit')?.(), handlers }
}

const clean = pc => assert.deepEqual(fs.existsSync(pc.folder) ? fs.readdirSync(pc.folder) : [], [], 'no note is left')

test('a normal start claims voidcode:// and leaves t3code:// with T3 Code', async () => {
  const pc = computer()
  pc.own('t3code', pc.t3)
  start(pc)
  await wait(5)
  assert.equal(pc.owner('voidcode'), pc.void)
  assert.equal(pc.owner('t3code'), pc.t3)
  clean(pc)
})

test('a sign-in has t3code:// only until the browser came back, then T3 Code has it exactly as before', async () => {
  const pc = computer()
  pc.own('t3code', pc.t3, 'T3 own title')
  let during = null
  const app = start(pc, { open: async (event, url) => ((during = [pc.owner('t3code'), url]), 'callback') })
  assert.equal(await app.signIn('https://sign-in.example'), 'callback')
  assert.deepEqual(during, [pc.void, 'https://sign-in.example'])
  assert.deepEqual(pc.links.get('t3code'), { exe: pc.t3, extra: 'T3 own title' })
  clean(pc)
})

test('without T3 Code the link is gone again after the sign-in, also when it failed', async () => {
  const pc = computer()
  const app = start(pc, { open: async () => Promise.reject(new Error('timed out')) })
  await assert.rejects(app.signIn('x'), /timed out/)
  assert.equal(pc.owner('t3code'), null)
  assert.equal(pc.owner('voidcode'), pc.void)
  clean(pc)
})

test('a sign-in that never answers gives the link back after a while', async () => {
  const pc = computer()
  pc.own('t3code', pc.t3)
  const app = start(pc, { claimMs: 60, open: () => new Promise(() => {}) })
  void app.signIn('x')
  assert.equal(pc.owner('t3code'), pc.void)
  await wait(150)
  assert.equal(pc.owner('t3code'), pc.t3)
  clean(pc)
})

test('a second attempt takes over from the first: the first ending changes nothing, the second gives back to T3 Code', async () => {
  const pc = computer()
  pc.own('t3code', pc.t3)
  const ends = []
  const app = start(pc, { open: () => new Promise(resolve => ends.push(resolve)) })
  const first = app.signIn('1')
  const second = app.signIn('2')
  ends[0]()
  await first
  assert.equal(pc.owner('t3code'), pc.void, 'the second one still waits')
  ends[1]()
  await second
  assert.equal(pc.owner('t3code'), pc.t3)
  clean(pc)
})

test('quitting during a sign-in gives the link back at once', () => {
  const pc = computer()
  pc.own('t3code', pc.t3)
  const app = start(pc, { open: () => new Promise(() => {}) })
  void app.signIn('x')
  assert.equal(pc.owner('t3code'), pc.void)
  app.quit()
  assert.equal(pc.owner('t3code'), pc.t3)
  clean(pc)
})

test('after a crash the next start gives the link back, but not the short-lived second start the browser makes', () => {
  const pc = computer()
  pc.own('t3code', pc.t3, 'as it was')
  void start(pc, { open: () => new Promise(() => {}) }).signIn('x') // and then the power goes
  assert.equal(start(pc, { lock: false }).got, false)
  assert.equal(pc.owner('t3code'), pc.void, 'the running one still waits for its answer')
  start(pc)
  assert.deepEqual(pc.links.get('t3code'), { exe: pc.t3, extra: 'as it was' })
  clean(pc)
})

test('after a crash and an update to another folder the link still goes back', () => {
  const pc = computer()
  pc.own('t3code', pc.t3)
  void start(pc, { open: () => new Promise(() => {}) }).signIn('x')
  start(pc, { exe: pc.program('elsewhere/Void Code.exe') })
  assert.equal(pc.owner('t3code'), pc.t3)
  clean(pc)
})

test('T3 Code took its link back meanwhile: it stays there, at the end and after a crash', async () => {
  const pc = computer()
  pc.own('t3code', pc.t3)
  const newer = pc.program('t3/T3 Code (Nightly).exe')
  const app = start(pc, { open: async () => void pc.own('t3code', newer) })
  await app.signIn('x')
  assert.equal(pc.owner('t3code'), newer)
  clean(pc)
  void start(pc, { open: () => new Promise(() => {}) }).signIn('x')
  pc.own('t3code', pc.t3)
  start(pc)
  assert.equal(pc.owner('t3code'), pc.t3)
  clean(pc)
})

test('T3 Code was uninstalled during the sign-in: no link to a program that is gone', async () => {
  const pc = computer()
  pc.own('t3code', pc.t3)
  const app = start(pc, { open: async () => void fs.unlinkSync(pc.t3) })
  await app.signIn('x')
  assert.equal(pc.owner('t3code'), null)
  clean(pc)
})

test("when the saved copy cannot be read back, at least T3 Code's program gets its link", async () => {
  const pc = computer()
  pc.own('t3code', pc.t3)
  pc.registry.import = () => {
    throw new Error('reg.exe is blocked')
  }
  await start(pc).signIn('x')
  assert.equal(pc.owner('t3code'), pc.t3)
  clean(pc)
})

test('the entry an earlier Void Code kept for good is removed, one of T3 Code is not', async () => {
  const pc = computer()
  const old = path.join(pc.dir, 'Programs', 't3code', 'Void Code.exe') // gone since the update
  pc.own('t3code', old)
  start(pc)
  await wait(5)
  assert.equal(pc.owner('t3code'), null)
  // Another place of an earlier version: found through what Windows says.
  pc.own('t3code', path.join(pc.dir, 'D-drive', 'Void Code.exe'))
  start(pc)
  await wait(5)
  assert.equal(pc.owner('t3code'), null)
  // The second start for a moment leaves everything alone.
  pc.own('t3code', old)
  start(pc, { lock: false })
  await wait(5)
  assert.equal(pc.owner('t3code'), old)
  // A sign-in before the clean-up does not bring the old entry back.
  await start(pc).signIn('x')
  assert.equal(pc.owner('t3code'), null)
  clean(pc)
})

test('the user chose another program in Windows: the sign-in says so instead of waiting for nothing', async () => {
  const pc = computer()
  const app = start(pc, { info: async () => ({ path: pc.t3, name: 'T3 Code' }), open: () => wait(20) })
  await app.signIn('x')
  assert.equal(app.boxes.length, 1)
  assert.match(app.boxes[0].detail, /T3 Code/)
  assert.match(app.boxes[0].detail, /E-Mail/)
})

test('a sign-in still opens when the link cannot be taken, and other channels stay as they are', async () => {
  const pc = computer()
  fs.writeFileSync(pc.folder, 'a file where the folder should be')
  const app = start(pc)
  assert.equal(await app.signIn('x'), 'done')
  assert.equal(pc.owner('t3code'), null)
  assert.ok(app.log.some(line => /could not be taken/.test(line)))
  const other = () => {}
  const seen = new Map()
  const ipcMain = { handle: (channel, fn) => seen.set(channel, fn) }
  installLinks({ app: { ...app.app, on() {} }, ipcMain, folder: pc.folder, registry: pc.registry, exe: pc.void })
  ipcMain.handle('desktop:other', other)
  assert.equal(seen.get('desktop:other'), other)
})

test('reads who has a link from an exported key', () => {
  const key = value => `Windows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\Software\\Classes\\t3code]\r\n@="URL:t3code"\r\n\r\n[HKEY_CURRENT_USER\\Software\\Classes\\t3code\\shell\\open\\command]\r\n@=${value}\r\n\r\n`
  assert.equal(commandIn(key('"\\"C:\\\\Users\\\\Jörg Ä\\\\T3 Code.exe\\" \\"%1\\""')).exe, 'C:\\Users\\Jörg Ä\\T3 Code.exe')
  assert.equal(commandIn(key('"C:\\\\t3.exe %1"')).exe, 'C:\\t3.exe')
  assert.deepEqual(commandIn(key('hex(2):25,00')), { command: null, exe: null })
  assert.equal(commandIn('Windows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\Software\\Classes\\t3code]\r\n@="x"\r\n'), null)
})

/** Loads the file as boot.cjs does, with a stand-in for 'electron' and for the platform. */
function loadInApp({ platform = 'win32', base } = {}) {
  const Module = require('node:module')
  const original = Module._load
  const original32 = Object.getOwnPropertyDescriptor(process, 'platform')
  const set = () => true
  const app = { setAsDefaultProtocolClient: set, removeAsDefaultProtocolClient: set, isDefaultProtocolClient: () => false, requestSingleInstanceLock: () => false, on() {} }
  const dir = fs.mkdtempSync(path.join(home, 'boot-'))
  // As apply-dist.mjs lays them out: every file of void/desktop as void-<name>.cjs.
  const desktop = path.dirname(LINKS)
  for (const file of fs.readdirSync(desktop).filter(f => f.endsWith('.cjs'))) fs.copyFileSync(path.join(desktop, file), path.join(dir, `void-${file}`))
  Module._load = function (request, ...rest) {
    return request === 'electron' ? { app, ipcMain: { handle() {} }, dialog: {} } : original.call(this, request, ...rest)
  }
  Object.defineProperty(process, 'platform', { ...original32, value: platform })
  process.versions.electron ?? Object.defineProperty(process.versions, 'electron', { value: '0', configurable: true, enumerable: true })
  if (base !== undefined) process.env.VOID_PORT_BASE = base
  try {
    require(path.join(dir, 'void-links.cjs'))
  } finally {
    Module._load = original
    Object.defineProperty(process, 'platform', original32)
    delete process.versions.electron
    delete process.env.VOID_PORT_BASE
  }
  return app.setAsDefaultProtocolClient !== set
}

test('in the app it is active on Windows only, and never in a test copy', () => {
  assert.equal(loadInApp(), true)
  assert.equal(loadInApp({ base: '' }), true)
  assert.equal(loadInApp({ base: '34860' }), false)
  assert.equal(loadInApp({ base: 'nonsense' }), false, 'also with an unusable block')
  assert.equal(loadInApp({ platform: 'linux' }), false)
  assert.ok(!fs.existsSync(path.join(voidHome, 'void', 'links')), 'loading alone writes nothing')
})
