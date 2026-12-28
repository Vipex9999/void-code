// The links on Linux (void/desktop/links-linux.cjs behind links.cjs): t3code:// only while a sign-in waits for the
// browser, and what mimeapps.list said before comes back, letter by letter. In a home folder of its own, with a
// stand-in for Electron and for xdg-mime; the real ones are never asked, on any system.
//   node --test void/tests/links-linux.test.mjs
import { home } from './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { installLinks } = require('../desktop/links.cjs')
const { linuxLinks, ENTRY, SIGN_IN_ENTRY } = require('../desktop/links-linux.cjs')

const OPEN = 'clerk:oauth-transport:open'
const KIND = 'x-scheme-handler/t3code'
const T3_ENTRY = 'com.t3tools.T3Code.desktop'
const EXEC = 'Exec="/home/jörg/Void Code.AppImage" %U'

/** A computer with a home folder. `list`: its mimeapps.list; `t3`: T3 Code is installed. */
function computer({ list = null, t3 = true, xdgMime = true, exec = EXEC, t3Exec = 'Exec=t3code %U' } = {}) {
  const dir = fs.mkdtempSync(path.join(home, 'Jörg linux-'))
  const env = { XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_DATA_HOME: path.join(dir, 'share'), XDG_DATA_DIRS: path.join(dir, 'none') }
  const applications = path.join(env.XDG_DATA_HOME, 'applications')
  const file = path.join(env.XDG_CONFIG_HOME, 'mimeapps.list')
  fs.mkdirSync(applications, { recursive: true })
  fs.mkdirSync(env.XDG_CONFIG_HOME)
  fs.writeFileSync(path.join(applications, ENTRY), `[Desktop Entry]\nType=Application\nName=Void Code\n${exec}\nIcon=/icons/void.png\nMimeType=x-scheme-handler/voidcode;\n`)
  if (t3) fs.writeFileSync(path.join(applications, T3_ENTRY), `[Desktop Entry]\nName=T3 Code\n${t3Exec}\nMimeType=${KIND};\n`)
  if (list !== null) fs.writeFileSync(file, list)
  const pc = {
    dir, env, applications, file, xdgMime, calls: [], extra: null, refuses: false,
    folder: path.join(dir, 'links'),
    hidden: path.join(applications, SIGN_IN_ENTRY),
    list: () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null),
    entries: () => fs.readdirSync(applications).filter(name => name.endsWith('.desktop')).sort(),
    /** The line of mimeapps.list, else any entry that names the kind itself, as desktops do it. */
    opens() {
      const line = (pc.list() ?? '').split('[Added')[0].split('\n').find(text => text.startsWith(`${KIND}=`))
      const there = name => fs.existsSync(path.join(applications, name))
      return line?.slice(KIND.length + 1).split(';').find(name => name && there(name)) ?? pc.entries().find(name => fs.readFileSync(path.join(applications, name), 'utf8').includes(`MimeType=${KIND}`)) ?? ''
    },
    run(command, args) {
      pc.calls.push([command, ...args])
      if (command === 'update-desktop-database') throw Object.assign(new Error('not there'), { code: 'ENOENT' })
      assert.equal(command, 'xdg-mime')
      if (!pc.xdgMime) throw Object.assign(new Error('spawn xdg-mime ENOENT'), { code: 'ENOENT' })
      if (args[0] === 'query') return `${pc.opens()}\n`
      assert.deepEqual(args, ['default', SIGN_IN_ENTRY, KIND])
      if (pc.refuses) throw Object.assign(new Error('exit 4'), { status: 4 })
      // xdg-mime puts the new line first in its section and takes the old ones out.
      const lines = (pc.list() ?? '').split('\n').filter((text, at, all) => !(text.startsWith(`${KIND}=`) && !all.slice(0, at).includes('[Added Associations]')))
      if (!lines.includes('[Default Applications]')) lines.unshift('[Default Applications]')
      lines.splice(lines.indexOf('[Default Applications]') + 1, 0, `${KIND}=${SIGN_IN_ENTRY}`)
      fs.writeFileSync(file, lines.join('\n') + (pc.extra ?? ''))
      return ''
    },
  }
  return pc
}

/** One start of Void Code on that computer. */
function start(pc, { open = async () => 'done', locale = 'de' } = {}) {
  const handlers = new Map(), events = new Map(), boxes = [], log = []
  const forbidden = () => assert.fail("Electron's own function for links was used")
  const app = {
    setAsDefaultProtocolClient: forbidden, removeAsDefaultProtocolClient: forbidden, isDefaultProtocolClient: forbidden,
    requestSingleInstanceLock: () => true, whenReady: async () => {}, getLocale: () => locale, on: (name, fn) => events.set(name, fn),
  }
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn) }
  const exe = '/tmp/.mount_abc/void-code'
  installLinks({ app, ipcMain, folder: pc.folder, exe, env: pc.env, claimMs: 60_000, dialog: { showMessageBox: async box => void boxes.push(box) }, log: line => log.push(line), ...linuxLinks({ app, exe, env: pc.env, home: pc.dir, run: pc.run }) })
  app.requestSingleInstanceLock()
  app.setAsDefaultProtocolClient('t3code')
  ipcMain.handle(OPEN, open)
  return { boxes, log, signIn: () => handlers.get(OPEN)({}, 'https://sign-in.example'), quit: () => events.get('will-quit')?.() }
}

const said = async app => (await new Promise(resolve => setTimeout(resolve, 10)), app.boxes.map(box => box.detail))
function clean(pc) {
  assert.ok(!fs.existsSync(pc.hidden), 'the hidden entry is gone')
  assert.deepEqual(fs.existsSync(pc.folder) ? fs.readdirSync(pc.folder) : [], [], 'no note is left')
  assert.deepEqual(fs.readdirSync(pc.env.XDG_CONFIG_HOME).filter(name => name !== 'mimeapps.list'), [])
}

test('a normal start asks nobody and changes nothing: the line for voidcode:// is written elsewhere', () => {
  const pc = computer({ list: `[Default Applications]\n${KIND}=${T3_ENTRY}\n` })
  start(pc)
  assert.deepEqual(pc.calls, [])
  assert.equal(pc.list(), `[Default Applications]\n${KIND}=${T3_ENTRY}\n`)
  clean(pc)
})

test('a sign-in has the link only until the browser came back, then the list is as before, letter by letter', async () => {
  const list = `# my own list\n[Default Applications]\n${KIND}=${T3_ENTRY};other.desktop;\ntext/html=firefox.desktop\nimage/png=gimp.desktop;\n\n[Added Associations]\nimage/png=gimp.desktop;\n`
  const pc = computer({ list })
  let during = null
  const app = start(pc, { open: async () => ((during = [pc.opens(), fs.readFileSync(pc.hidden, 'utf8')]), 'callback') })
  assert.equal(await app.signIn(), 'callback')
  assert.equal(during[0], SIGN_IN_ENTRY)
  // It starts the app the way the lasting entry does, names the link itself and shows in no menu.
  for (const line of [EXEC, 'Icon=/icons/void.png', 'NoDisplay=true', `MimeType=${KIND};`]) assert.ok(during[1].split('\n').includes(line), line)
  assert.deepEqual(await said(app), [])
  assert.equal(pc.opens(), T3_ENTRY)
  assert.equal(pc.list(), list)
  clean(pc)
})

test('a line xdg-mime does not recognise stays, and stands there once', async () => {
  const list = `[Default Applications]\ntext/html=firefox.desktop\n${KIND} = ${T3_ENTRY}\n`
  const pc = computer({ list })
  await start(pc).signIn()
  assert.equal(pc.list(), list)
  clean(pc)
})

test('T3 Code without a line of its own has the link again, and no line is left', async () => {
  const pc = computer({ list: '[Default Applications]\ntext/html=firefox.desktop\n' })
  assert.equal(pc.opens(), T3_ENTRY)
  await start(pc, { open: async () => assert.equal(pc.opens(), SIGN_IN_ENTRY) }).signIn()
  assert.equal(pc.opens(), T3_ENTRY)
  assert.equal(pc.list(), '[Default Applications]\ntext/html=firefox.desktop\n')
  clean(pc)
})

test('without T3 Code nobody has the link afterwards, also when the sign-in failed', async () => {
  const pc = computer({ t3: false })
  await assert.rejects(start(pc, { open: async () => Promise.reject(new Error('timed out')) }).signIn(), /timed out/)
  assert.equal(pc.opens(), '')
  assert.doesNotMatch(pc.list(), /t3code/)
  clean(pc)
})

test('a desktop that also adds the entry to its candidates: only that name goes', async () => {
  const pc = computer({ t3: false })
  pc.extra = `\n[Added Associations]\n${KIND}=${SIGN_IN_ENTRY};other.desktop;\n`
  await start(pc).signIn()
  assert.doesNotMatch(pc.list(), /sign-in/)
  assert.match(pc.list(), /\[Added Associations\]\nx-scheme-handler\/t3code=other\.desktop;\n/)
  clean(pc)
})

test('a sign-in cut off by a crash is put right at the next start', async () => {
  for (const [options, line] of [[{ list: `[Default Applications]\n${KIND}=${T3_ENTRY}\n` }, `${KIND}=${T3_ENTRY}`], [{ t3: false }, null]]) {
    const pc = computer(options)
    void start(pc, { open: () => new Promise(() => {}) }).signIn()
    assert.equal(pc.opens(), SIGN_IN_ENTRY)
    // The app is gone without a word; the next start is another program path (an AppImage mounts anew).
    start(pc)
    assert.equal(pc.list().split('\n').find(text => text.startsWith(KIND)) ?? null, line)
    clean(pc)
  }
})

test('closing the app gives the link back', async () => {
  const pc = computer({ list: `[Default Applications]\n${KIND}=${T3_ENTRY}\n` })
  const app = start(pc, { open: () => new Promise(() => {}) })
  void app.signIn()
  app.quit()
  assert.equal(pc.opens(), T3_ENTRY)
  clean(pc)
})

test('T3 Code that takes its link back meanwhile keeps it, and one that is gone gets no line', async () => {
  const pc = computer()
  await start(pc, { open: async () => fs.writeFileSync(pc.file, `[Default Applications]\n${KIND}=${T3_ENTRY}\n`) }).signIn()
  assert.equal(pc.list(), `[Default Applications]\n${KIND}=${T3_ENTRY}\n`)
  clean(pc)
  const other = computer({ list: `[Default Applications]\n${KIND}=${T3_ENTRY}\n` })
  await start(other, { open: async () => fs.unlinkSync(path.join(other.applications, T3_ENTRY)) }).signIn()
  assert.equal(other.list(), '[Default Applications]\n')
  clean(other)
})

test('without xdg-mime nothing is changed, and the user hears what is missing', async () => {
  const list = `[Default Applications]\n${KIND}=${T3_ENTRY}\n`
  for (const [locale, words] of [['de', /Paket xdg-utils.*Code per E-Mail/], ['en', /package xdg-utils.*code by email/]]) {
    const pc = computer({ list, xdgMime: false })
    const app = start(pc, { locale })
    assert.equal(await app.signIn(), 'done')
    const [text, more] = await said(app)
    assert.match(text, words)
    assert.equal(more, undefined)
    assert.equal(pc.list(), list)
    clean(pc)
  }
})

test('a system that keeps the link with another program is left alone, and the user hears with which', async () => {
  const pc = computer({ list: `[Default Applications]\n${KIND}=${T3_ENTRY}\n` })
  pc.refuses = true
  const app = start(pc)
  await app.signIn()
  assert.deepEqual(await said(app), ['Dein System öffnet den Link aus dem Browser mit „T3 Code“. Melde dich stattdessen mit dem Code per E-Mail an.'])
  assert.equal(pc.opens(), T3_ENTRY)
  clean(pc)
})

test('a list that is a link into another folder stays one', { skip: process.platform === 'win32' && 'links to files need rights on Windows' }, async () => {
  const pc = computer({ list: '' })
  const real = path.join(pc.dir, 'my-settings.list')
  fs.writeFileSync(real, `[Default Applications]\n${KIND}=${T3_ENTRY}\n`, { mode: 0o600 })
  fs.unlinkSync(pc.file)
  fs.symlinkSync(real, pc.file)
  await start(pc).signIn()
  assert.ok(fs.lstatSync(pc.file).isSymbolicLink())
  assert.equal(fs.readFileSync(real, 'utf8'), `[Default Applications]\n${KIND}=${T3_ENTRY}\n`)
  assert.equal(fs.statSync(real).mode & 0o777, 0o600)
})

const realXdgMime = process.platform === 'linux' && spawnSync('xdg-mime', ['--version']).status === 0
test('the same with the real xdg-mime, in folders of this test', { skip: !realXdgMime && 'needs xdg-mime' }, async () => {
  // It only names an entry whose program is there, and reads its path up to the first space.
  const there = { exec: 'Exec=/bin/sh %U', t3Exec: 'Exec=/bin/sh %U' }
  for (const [options, line, opens] of [
    [{ list: `[Default Applications]\ntext/html=firefox.desktop\n${KIND}=${T3_ENTRY}\n` }, `${KIND}=${T3_ENTRY}`, T3_ENTRY],
    [{ t3: false }, null, ''],
  ]) {
    const pc = computer({ ...options, ...there })
    // No desktop is named, so xdg-mime uses its own plain way and asks none that runs here.
    const env = { PATH: process.env.PATH, HOME: pc.dir, ...pc.env, XDG_CURRENT_DESKTOP: 'X-Generic' }
    const ask = (...args) => execFileSync('xdg-mime', args, { env, encoding: 'utf8' }).trim()
    pc.run = (command, args) => execFileSync(command, args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    let during = null
    await start(pc, { open: async () => (during = ask('query', 'default', KIND)) }).signIn()
    assert.equal(during, SIGN_IN_ENTRY)
    assert.equal(ask('query', 'default', KIND), opens)
    assert.equal((pc.list() ?? '').split('\n').find(text => text.startsWith(KIND)) ?? null, line)
    if (options.list) assert.match(pc.list(), /^text\/html=firefox\.desktop$/m)
    clean(pc)
  }
})
