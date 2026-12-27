// The parts of the move on their own: how paths are changed in text, PATH, launchers, the registry's format, links, and
// the work after the move with a made-up Windows. The move as a whole: move.test.mjs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { after, describe, test } from 'node:test'
import { DESKTOP, buildWorld, home, journal, json, shim, snapshot, startMove, windows, withEnv } from './fixtures/move-world.mjs'

const require = createRequire(import.meta.url)
const load = name => require(path.join(DESKTOP, `${name}.cjs`))
const { createMapper, inverse, isInside, samePath } = load('move-paths')
const { JOBS, isVoidShim, movePathEntry, purge } = load('move-after')
const { parseExport, oldProgram, processes, setUserVariable, readValue } = load('move-system')
const { changeOf, fixShortcuts } = load('move-shortcuts')
const { TEXTS, pickLanguage, reasonText } = load('move-texts')
const { COLUMNS } = load('move-db')

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'void-move-')))
after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))
let worlds = 0
const world = () => {
  const root = path.join(base, String(++worlds))
  fs.mkdirSync(root)
  return buildWorld(root)
}

describe('paths', () => {
  const OLD = 'C:\\Users\\Home\\.t3'
  const NEW = 'C:\\Users\\Home\\.void'
  const map = createMapper([{ from: OLD, to: NEW }])

  test('any spelling is found, and stays the way it is spelled', () => {
    for (const [from, to] of [
      [OLD, NEW],
      [`${OLD}\\`, `${NEW}\\`],
      [`${OLD}\\worktrees\\a`, `${NEW}\\worktrees\\a`],
      ['c:/users/HOME/.T3/scratch', 'c:/users/HOME/.void/scratch'],
      ['C:\\Users\\Home/.t3/x', 'C:\\Users\\Home/.void/x'],
      ['/C:/Users/Home/.t3/userdata/a.jpg', '/C:/Users/Home/.void/userdata/a.jpg'],
      ['\\\\?\\C:\\Users\\Home\\.t3\\x', '\\\\?\\C:\\Users\\Home\\.void\\x'],
    ]) assert.equal(map.path(from), to)
    assert.equal(createMapper([{ from: '/home/u/.t3', to: '/home/u/.void' }]).path('/home/u/.t3/a'), '/home/u/.void/a')
  })

  test('what only looks like it is not touched', () => {
    for (const same of [`${OLD}code\\x`, 'C:\\Users\\Home\\.t3.codes', 'C:\\Users\\Home2\\.t3\\x', 'D:\\Users\\Home\\.t3', 'x C:\\Users\\Home\\.t3', 'https://x.t3.codes/', '', null, 5]) assert.equal(map.path(same), same)
    for (const same of ['see .t3/x', `${OLD}code`, 'fooC:\\Users\\Home\\.t3\\x']) assert.equal(map.text(same), same)
  })

  test('inside a command, a list and JSON', () => {
    assert.equal(map.text(`node "${OLD}\\a b.js" --dir=${OLD} ${OLD}/x;${OLD}`), `node "${NEW}\\a b.js" --dir=${NEW} ${NEW}/x;${NEW}`)
    assert.equal(map.text('file:///C:/Users/Home/.t3/x.html'), 'file:///C:/Users/Home/.void/x.html')
    assert.equal(map.text(JSON.stringify({ p: `${OLD}\\x` })), JSON.stringify({ p: `${NEW}\\x` }))
    const value = { a: [`${OLD}\\x`, 1, null], b: { c: 'no' } }
    assert.deepEqual(map.deep(value), { a: [`${NEW}\\x`, 1, null], b: { c: 'no' } })
    assert.equal(map.deep(value.b), value.b, 'the same object when nothing changes')
    const posix = createMapper([{ from: '/home/u/.t3', to: '/home/u/.void' }])
    if (process.platform !== 'darwin') assert.equal(posix.text('PATH=/home/u/.t3/bin:/mnt/home/u/.t3/x'), 'PATH=/home/u/.void/bin:/mnt/home/u/.t3/x')
  })

  test('a folder that stayed keeps its path, and the way back is exact', () => {
    const stayed = `${OLD}\\worktrees\\p\\busy`
    const some = createMapper([{ from: OLD, to: NEW }, { from: stayed, to: stayed }])
    assert.equal(some.path(`${stayed}\\src`), `${stayed}\\src`)
    assert.equal(some.path(`${stayed}2`), `${NEW}\\worktrees\\p\\busy2`)
    assert.equal(some.text(`cd "${stayed}" && ls ${OLD}\\x`), `cd "${stayed}" && ls ${NEW}\\x`)
    assert.equal(inverse(map).path(map.path(`${OLD}/x`)), `${OLD}/x`)
    const later = createMapper([{ from: stayed, to: `${NEW}\\worktrees\\p\\busy` }])
    assert.equal(later.path(`${stayed.replaceAll('\\', '/')}/a`), 'C:/Users/Home/.void/worktrees/p/busy/a')
  })

  test('comparing', () => {
    assert.ok(samePath('C:\\A\\b\\', 'c:/a/B'))
    assert.ok(!samePath('C:\\A', 'C:\\A\\b') && !samePath(null, 'C:\\A'))
    assert.ok(isInside('C:\\A', 'c:\\a\\b') && isInside('C:\\A', 'C:\\A') && !isInside('C:\\A', 'C:\\AB') && !isInside('C:\\A', 'D:\\A\\b'))
    assert.ok(isInside('/a', '/a/..b') && !isInside('/a', '/b'))
  })
})

describe('PATH', () => {
  const from = 'C:\\Users\\Home\\.t3\\bin'
  const to = 'C:\\Users\\Home\\.void\\bin'
  const expand = v => v.replace('%USERPROFILE%', 'C:\\Users\\Home')

  test('the entry changes where it stands; variables, order and empty entries stay', () => {
    assert.equal(movePathEntry(`%SystemRoot%;;${from};C:\\b;`, from, to), `%SystemRoot%;;${to};C:\\b;`)
    assert.equal(movePathEntry(`c:/users/home/.T3/bin/;C:\\b`, from, to), `${to};C:\\b`)
    assert.equal(movePathEntry(`%USERPROFILE%\\.t3\\bin;C:\\b`, from, to, { expand }), '%USERPROFILE%\\.void\\bin;C:\\b')
    assert.equal(movePathEntry(`${from};C:\\b;${from}`, from, to), `${to};C:\\b`, 'once')
    assert.equal(movePathEntry(`${to};C:\\b;${from}`, from, to), `${to};C:\\b`)
  })
  test('without the entry nothing changes; a real T3 Code keeps its own', () => {
    for (const same of ['C:\\b', '', `${from}2;C:\\b`]) assert.equal(movePathEntry(same, from, to), same)
    assert.equal(movePathEntry(`C:\\a;${from};C:\\b`, from, to, { keepOld: true }), `C:\\a;${from};${to};C:\\b`)
  })
})

test('a launcher is ours only when it starts Void Code', () => {
  assert.ok(isVoidShim(shim('C:\\Users\\Home\\AppData\\Local\\Programs\\t3code\\Void Code.exe')))
  assert.ok(isVoidShim(shim('C:\\100% mine\\Void Code.exe')))
  assert.ok(!isVoidShim(shim('C:\\Programs\\t3code\\T3 Code (Beta).exe')))
  assert.ok(!isVoidShim('@echo off\r\nif exist "C:\\Void Code.exe" goto run'))
  assert.ok(!isVoidShim(null) && !isVoidShim(''))
})

test('the registry as reg.exe exports it', () => {
  const hex = [...Buffer.from('%A%\\ü;C:\\b\0', 'utf16le')].map(b => b.toString(16).padStart(2, '0')).join(',')
  const text = `Windows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\Environment]\r\n"Path"=hex(2):${hex.slice(0, 30)}\\\r\n  ${hex.slice(30)}\r\n"One \\"x\\""="C:\\\\a"\r\n"N"=dword:00000001\r\n\r\n[HKEY_CURRENT_USER\\Environment\\Sub]\r\n@="\\"C:\\\\Void Code.exe\\" \\"%1\\""\r\n`
  assert.deepEqual(parseExport(text), {
    Environment: { Path: { type: 'REG_EXPAND_SZ', data: '%A%\\ü;C:\\b' }, 'One "x"': { type: 'REG_SZ', data: 'C:\\a' }, N: { type: 'dword', data: 'dword:00000001' } },
    'Environment\\Sub': { '': { type: 'REG_SZ', data: '"C:\\Void Code.exe" "%1"' } },
  })
})

test('Windows tells which programs run', { skip: !windows && process.platform !== 'linux' }, () => {
  assert.ok(processes().some(p => p.pid === process.pid && samePath(p.exe, process.execPath)))
  if (windows) assert.ok(processes(['plain']).some(p => p.pid === process.pid))
})

describe('after the move', () => {
  const context = (w, system = {}) => {
    const lines = []
    const plan = { ...home.planFor({ legacy: w.t3, home: w.to }, { home: w.user, places: { appData: w.appData, localAppData: w.localAppData }, newExe: w.newExe }), dir: w.root, oldDir: w.oldDir, oldExe: w.oldExe }
    return { plan, env: w.env, log: text => lines.push(text), lines, system: { ...load('move-system'), powershellWorks: () => true, ...system } }
  }
  const listed = w => Object.keys(json(w.registry)).filter(k => k.includes('e9197887'))

  test('the old uninstaller is used while Windows knows the old program', () => {
    const w = world()
    const calls = []
    const uninstall = (file, dir) => {
      calls.push([file, dir])
      fs.rmSync(dir, { recursive: true })
    }
    assert.equal(withEnv(w, () => JOBS['old-program'](context(w, { runUninstaller: uninstall }))), true)
    assert.deepEqual(calls, [[path.join(w.oldDir, 'Uninstall Void Code.exe'), w.oldDir]])
    assert.deepEqual(listed(w), [])
  })

  test('without PowerShell it would close every Void Code: only the old program is retired', () => {
    const w = world()
    const c = context(w, { powershellWorks: () => false, runUninstaller: () => assert.fail('started it') })
    assert.equal(withEnv(w, () => JOBS['old-program'](c)), false)
    assert.deepEqual(fs.readdirSync(w.oldDir).sort(), ['Uninstall Void Code.exe', 'Void Code.exe.replaced', 'resources'])
    assert.equal(listed(w).length, 2)
  })

  test('the uninstaller restored a locked folder: tried again later', () => {
    const w = world()
    assert.equal(withEnv(w, () => JOBS['old-program'](context(w, { runUninstaller: () => {} }))), false)
    assert.ok(!fs.existsSync(w.oldExe))
    // The retired program alone does not count as removed.
    assert.equal(withEnv(w, () => JOBS['old-program'](context(w, { runUninstaller: () => {} }))), false)
  })

  test('half removed (no uninstaller, or no entry): the folder goes, unless a T3 Code lives in it', () => {
    const w = world()
    fs.rmSync(path.join(w.oldDir, 'Uninstall Void Code.exe'))
    assert.equal(withEnv(w, () => JOBS['old-program'](context(w, { runUninstaller: () => assert.fail('none there') }))), true)
    assert.ok(!fs.existsSync(w.oldDir))
    assert.deepEqual(listed(w), [])

    const shared = world()
    fs.writeFileSync(path.join(shared.oldDir, 'T3 Code (Beta).exe'), 't3')
    assert.equal(withEnv(shared, () => JOBS['old-program'](context(shared, { runUninstaller: () => assert.fail('would remove T3 Code') }))), false)
    assert.ok(fs.existsSync(path.join(shared.oldDir, 'T3 Code (Beta).exe')) && fs.existsSync(path.join(shared.oldDir, 'resources')))
  })

  test('no uninstaller, and the folder could not be deleted at first: the next try still finishes it', () => {
    const w = world()
    fs.rmSync(path.join(w.oldDir, 'Uninstall Void Code.exe'))
    const failing = context(w, { stop() { throw new Error('in use') } })
    assert.throws(() => withEnv(w, () => JOBS['old-program'](failing)))
    // As retire() leaves it.
    fs.renameSync(w.oldExe, `${w.oldExe}.replaced`)
    assert.equal(withEnv(w, () => JOBS['old-program'](context(w))), true)
    assert.ok(!fs.existsSync(w.oldDir))
    assert.deepEqual(listed(w), [])
  })

  test("Electron's fs shows app.asar as a folder: deleting looks at the file itself, and only while it deletes", () => {
    const w = world()
    const { lstatSync } = fs
    const seen = []
    try {
      fs.lstatSync = (file, ...rest) => {
        if (String(file).endsWith('app.asar')) seen.push(process.noAsar)
        return lstatSync(file, ...rest)
      }
      withEnv(w, () => journal.removeTree(w.oldDir))
    } finally {
      fs.lstatSync = lstatSync
    }
    assert.deepEqual(seen, [true])
    assert.equal(process.noAsar, undefined)
    assert.ok(!fs.existsSync(w.oldDir))
  })

  test("empty folders of a T3 Code that lives in the old place by now stay", () => {
    const w = world()
    const thread = path.join(w.t3, 'scratch', '2026-12-30-t3-thread')
    fs.mkdirSync(thread)
    withEnv(w, () => JOBS['old-home'](context(w)))
    assert.ok(fs.existsSync(thread))
    fs.rmSync(path.join(w.t3, 'userdata'), { recursive: true })
    withEnv(w, () => JOBS['old-home'](context(w)))
    assert.ok(!fs.existsSync(thread))
  })

  test('the installer did it already; and never the folder this program is in', () => {
    const w = world()
    fs.rmSync(w.oldDir, { recursive: true })
    assert.equal(withEnv(w, () => JOBS['old-program'](context(w))), true)
    const own = context(world())
    own.plan.oldDir = path.dirname(own.plan.newExe)
    assert.equal(JOBS['old-program'](own), true)
    assert.ok(fs.existsSync(own.plan.newExe))
  })

  test('t3code:// and the update folder stay when they are a T3 Code\'s', () => {
    const w = world()
    const registry = json(w.registry)
    const command = 'Software\\Classes\\t3code\\shell\\open\\command'
    registry[command][''].data = '"C:\\T3 Code (Beta).exe" "%1"'
    registry['Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\t3'] = { DisplayName: { type: 'REG_SZ', data: 'T3 Code (Beta) 0.1.17' } }
    fs.writeFileSync(w.registry, JSON.stringify(registry))
    withEnv(w, () => {
      assert.equal(JOBS.link(context(w)), true)
      assert.equal(JOBS['update-cache'](context(w)), true)
    })
    assert.ok(command in json(w.registry))
    assert.ok(fs.existsSync(path.join(w.localAppData, 't3code-updater')))
  })

  test('PATH without the app\'s own note, or with a T3 Code\'s launcher still there', () => {
    const w = world()
    const before = json(w.registry).Environment
    withEnv(w, () => JOBS.path(context(w)))
    assert.deepEqual(json(w.registry).Environment, before, 'no note in the new folder: the entry is not ours')
    fs.mkdirSync(path.join(w.to, 'userdata'), { recursive: true })
    fs.writeFileSync(path.join(w.to, 'userdata', 'cli-command-path-entry'), 'x')
    fs.writeFileSync(path.join(w.t3, 'bin', 't3.cmd'), shim('C:\\T3 Code (Beta).exe'))
    withEnv(w, () => {
      JOBS.shims(context(w))
      JOBS.path(context(w))
    })
    assert.deepEqual(fs.readdirSync(path.join(w.t3, 'bin')), ['t3.cmd'])
    const entries = json(w.registry).Environment.Path.data.split(';')
    assert.ok(entries.some(e => e.includes('.t3')) && entries.filter(e => e.includes('.void')).length === 1)
    assert.match(fs.readFileSync(path.join(w.root, 'user-path-before.txt'), 'utf8'), /^REG_EXPAND_SZ\n/)
  })

  test('the copies go after their time, junctions only as links', () => {
    const w = world()
    const dir = startMove(w)
    const outside = path.join(w.user, 'keep')
    fs.mkdirSync(outside)
    fs.writeFileSync(path.join(outside, 'a'), 'a')
    fs.mkdirSync(path.join(dir, 'aside', 'x'), { recursive: true })
    fs.symlinkSync(outside, path.join(dir, 'aside', 'x', 'link'), 'junction')
    const root = path.dirname(dir)
    fs.writeFileSync(path.join(root, 'other.txt'), 'x')
    withEnv(w, () => purge(root))
    assert.ok(!fs.existsSync(dir))
    assert.deepEqual(fs.readdirSync(root).sort(), ['other.txt', 't3-move.json'])
    assert.equal(fs.readFileSync(path.join(outside, 'a'), 'utf8'), 'a')
  })

  test('which folder was the old program\'s', () => {
    const w = world()
    withEnv(w, () => {
      assert.equal(oldProgram({ localAppData: w.localAppData, newExe: w.newExe }), w.oldDir)
      fs.rmSync(w.oldDir, { recursive: true })
      assert.equal(oldProgram({ localAppData: w.localAppData, newExe: w.newExe }), w.oldDir, 'removed by the installer, its links still name it')
      assert.equal(oldProgram({ localAppData: w.localAppData, newExe: path.join(w.oldDir, 'Void Code.exe') }), null)
      assert.equal(setUserVariable('VOIDCODE_HOME', 'C:\\x', 'REG_SZ'), true)
      assert.equal(readValue('environment', 'voidcode_home').data, 'C:\\x')
    })
  })
})

describe('links on the desktop and the taskbar', () => {
  const oldExe = 'C:\\P\\t3code\\Void Code.exe'
  const newExe = 'C:\\P\\void-code\\Void Code.exe'
  const map = createMapper([{ from: 'C:\\U\\.t3', to: 'C:\\U\\.void' }])
  const to = link => changeOf(link, { map, oldExe, newExe })

  test('what changes', () => {
    assert.deepEqual(to({ target: oldExe, cwd: 'C:\\P\\t3code', args: '', icon: oldExe, iconIndex: 0 }), { target: newExe, appUserModelId: 'dev.vpex.voidcode', cwd: 'C:\\P\\void-code', icon: newExe, iconIndex: 0 })
    assert.deepEqual(to({ target: 'C:\\U\\.t3\\scratch\\a.html', cwd: 'C:\\U\\.t3\\scratch' }), { target: 'C:\\U\\.void\\scratch\\a.html', cwd: 'C:\\U\\.void\\scratch' })
    assert.deepEqual(to({ target: 'C:\\code.exe', args: '"C:\\U\\.t3\\scratch\\a"' }), { args: '"C:\\U\\.void\\scratch\\a"' })
    for (const other of [{ target: 'C:\\P\\t3code\\T3 Code (Beta).exe' }, { target: '' }, { target: 'C:\\U\\.t3code\\x' }]) assert.equal(to(other), null)
  })

  test('only those are written, with a copy; a broken one stops nothing', () => {
    const folder = path.join(base, 'links')
    fs.mkdirSync(folder)
    for (const name of ['A.lnk', 'B.lnk', 'C.LNK', 'd.txt']) fs.writeFileSync(path.join(folder, name), name)
    const written = []
    const shell = {
      readShortcutLink(file) {
        if (file.endsWith('A.lnk')) throw new Error('Failed to read shortcut link')
        return { target: file.endsWith('B.lnk') ? oldExe : 'C:\\other.exe' }
      },
      writeShortcutLink: (...args) => written.push(args) > 0,
    }
    const keep = path.join(folder, 'keep')
    assert.equal(fixShortcuts({ shell, folders: [folder, path.join(base, 'missing')], keep, map, oldExe, newExe }), 1)
    assert.deepEqual(written, [[path.join(folder, 'B.lnk'), 'update', { target: newExe, appUserModelId: 'dev.vpex.voidcode' }]])
    assert.deepEqual(fs.readdirSync(keep), ['B.lnk'])
  })
})

describe('what the window says', () => {
  test('the language of the app, else of the computer', () => {
    assert.equal(pickLanguage({ settings: { language: 'de' } }, 'en-US'), 'de')
    assert.equal(pickLanguage({ settings: { language: 'en' } }, 'de-DE'), 'en')
    assert.equal(pickLanguage({ language: 'system' }, 'de-AT'), 'de')
    assert.equal(pickLanguage(null, 'de'), 'de')
    assert.equal(pickLanguage({ settings: {} }, 'fr-FR'), 'en')
    assert.equal(pickLanguage(null, undefined), 'en')
  })

  test('with a folder of the own the notice says what T3 Code would do with it', () => {
    for (const texts of Object.values(TEXTS)) assert.match(texts.custom('X'), /T3 Code.*T3CODE_HOME/)
  })

  test('both languages say everything', () => {
    const shape = value => (typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v)])) : typeof value)
    assert.deepEqual(shape(TEXTS.de), shape(TEXTS.en))
    for (const step of load('move-steps').STEPS) assert.ok(TEXTS.de.steps[step] && TEXTS.en.steps[step], step)
    for (const texts of Object.values(TEXTS)) {
      assert.match(reasonText(texts, { code: 'busy', details: { pid: 42 } }), /42/)
      assert.ok(!reasonText(texts, { code: 'busy', details: { pid: null } }).includes('null'))
      assert.match(reasonText(texts, { code: 'space', details: { bytes: 1.5 * 1024 ** 3 } }), /1\.5 GB/)
      assert.equal(reasonText(texts, { code: 'EIO' }), reasonText(texts, null))
    }
  })
})

test('the database keys: no table is named twice for the same column', () => {
  const names = COLUMNS.map(c => `${c[0]}.${c[1]}`)
  assert.equal(new Set(names).size, names.length)
})

test('a pointer somebody broke does not hide an unfinished move', () => {
  const w = world()
  const dir = startMove(w)
  fs.writeFileSync(w.pointer, '{ half')
  const found = withEnv(w, () => journal.readPointer(w.localAppData))
  assert.deepEqual([found.state, found.dir, found.from, found.to], ['running', dir, w.t3, w.to])
  assert.ok(Object.keys(snapshot(w.t3)).length > 10)
})

const REGISTRATIONS = path.join(DESKTOP, '..', 'extensions', 'registrations.cjs')
test('the build brings every part along and decides before anything of the app runs', { skip: fs.existsSync(REGISTRATIONS) ? false : 'void/extensions/registrations.cjs is not here' }, () => {
  const checkout = path.join(base, 'checkout')
  const electron = path.join(checkout, 'apps', 'desktop', 'dist-electron')
  fs.mkdirSync(electron, { recursive: true })
  fs.mkdirSync(path.join(checkout, 'apps', 'server', 'dist'), { recursive: true })
  fs.writeFileSync(path.join(checkout, 'apps', 'server', 'dist', 'bin.mjs'), '#!/usr/bin/env node\n')
  fs.writeFileSync(path.join(electron, 'boot.cjs'), 'require("./main.cjs");\n')
  execFileSync(process.execPath, [path.join(DESKTOP, '..', 'apply-dist.mjs'), checkout], { stdio: 'pipe' })
  for (const name of fs.readdirSync(DESKTOP)) assert.ok(fs.existsSync(path.join(electron, `void-${name}`)), name)
  // Started from there each part finds the others.
  for (const name of ['home', 'move-steps', 'move-shortcuts']) execFileSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(electron, `void-${name}.cjs`))})`], { stdio: 'pipe' })
  assert.equal(typeof require(path.join(electron, 'void-registrations.cjs')).rewriteRegistrations, 'function')
  // Cloud Sync's service with everything it loads, from where the app has it.
  const features = path.join(checkout, 'apps', 'server', 'dist', 'void', 'features')
  execFileSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(path.join(features, 'cloud-sync', 'extension.mjs')).href)})`], { stdio: 'pipe', env: { ...process.env, VOID_PORT_BASE: '30000' } })
  const boot = fs.readFileSync(path.join(electron, 'boot.cjs'), 'utf8')
  const order = ['void-home.cjs', 'void-ports.cjs', 'void-move.cjs', 'void-links.cjs', 'main.cjs'].map(name => boot.indexOf(`require("./${name}")`))
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? -1)), boot)
  assert.match(boot, /if \(voidHome\.moving\) require\("\.\/void-move\.cjs"\);\nelse \{/)
})
