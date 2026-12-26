// Computer Use: the contract between the service and an engine (engine/client.mjs). The engine here is a stand-in in
// this process that answers from a table; the real one is never started.
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describeEngine } from '../features/computer-use/engine/client.mjs'
import { createService } from '../features/computer-use/service.mjs'

const ENGINE = path.join(import.meta.dirname, '..', 'features', 'computer-use', 'engine')
const EDITOR = { hwnd: 1, exe: 'editor.exe', description: 'Editor', class: 'EditorWnd', path: 'C:/Apps/editor.exe', title: 'Notes', x: 100, y: 50, w: 400, h: 200 }
const MUSIC = { hwnd: 3, exe: 'music.exe', description: 'Music', class: 'MusicWnd', path: 'C:/Apps/music.exe', title: 'Song', x: 0, y: 0, w: 300, h: 300 }
const GRANT = [{ found: true, name: 'Editor', exes: ['editor.exe'], tier: 'full' }]

/**
 * A service with a stand-in engine. `ready` is the engine's first line, `answers` what it says to a command: an object,
 * or a function of the request (it may take its time, and throw for a refusal). `calls` is what it was asked.
 */
function setup({ ready = {}, answers = {}, options = {} }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-engine-'))
  const exe = path.join(dir, 'engine')
  fs.writeFileSync(exe, '')
  const calls = []
  const pointer = { x: 5, y: 5 }
  const usual = {
    windows: { windows: [EDITOR, MUSIC] },
    foreground: { window: EDITOR },
    at: { window: EDITOR },
    screens: { screens: [{ index: 0, x: 0, y: 0, w: 1000, h: 800 }] },
    capture: r => ({ data: 'cGljdHVyZQ==', x: 0, y: 0, screenWidth: 1000, screenHeight: 800, width: r.width, height: r.height }),
    zoom: r => ({ data: 'em9vbQ==', width: r.width, height: r.height }),
    hide: r => ({ hidden: r.hwnds }),
    cursor: () => ({ ...pointer }),
    move: r => void Object.assign(pointer, { x: r.x, y: r.y }),
    click: r => void Object.assign(pointer, { x: r.x, y: r.y }),
    ...answers,
  }
  let say = () => {}
  const spawnEngine = () => {
    const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, kill() {} })
    say = message => proc.stdout.write(`${JSON.stringify(message)}\n`)
    // One request after the other, like the real engine.
    let turn = Promise.resolve()
    readline.createInterface({ input: proc.stdin }).on('line', line => {
      const { id, ...r } = JSON.parse(line)
      turn = turn.then(async () => {
        calls.push({ ...r, time: performance.now() })
        try {
          const answer = usual[r.cmd]
          say({ id, ok: true, ...(typeof answer === 'function' ? await answer(r) : answer) })
        } catch (error) {
          say({ id, ok: false, error: error.message })
        }
      })
    })
    proc.stdin.on('end', () => {
      proc.exitCode = 0
      proc.emit('exit')
    })
    say({ ready: true, pid: 1, ...ready })
    return proc
  }
  const svc = createService({ engineExe: () => exe, spawnEngine, enabled: () => true, dataDir: path.join(dir, 'data'), t3Db: null, ...options })
  svc.grant('t', GRANT, { clipboardRead: true, clipboardWrite: true })
  return {
    svc,
    calls,
    say: message => say(message),
    commands: () => calls.map(c => c.cmd),
    run: (name, args = {}, thread = 't') => svc.runTool(thread, name, args),
    async close() {
      await svc.release('test')
      await svc.metricsWritten()
      svc.stopEngine()
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}

const words = result => result.content.filter(c => c.type === 'text').map(c => c.text).join('\n')

test('what an engine can do is in its first line; one that names no contract version is version 1', () => {
  const v1 = { protocol: 1, platform: 'win32', scope: 'screen', can: { elements: false, settle: false, hideOthers: true, userInput: false, clipboard: true, background: false } }
  assert.deepEqual(describeEngine({ ready: true, pid: 7, elevated: false }), v1)
  assert.deepEqual(describeEngine({ ready: true, can: { settle: true } }), v1)
  assert.deepEqual(describeEngine({ ready: true, protocol: 2, platform: 'linux', scope: 'window', can: { settle: true, hideOthers: 'yes', other: true } }), {
    protocol: 2,
    platform: 'linux',
    scope: 'window',
    can: { elements: false, settle: true, hideOthers: false, userInput: false, clipboard: false, background: false },
  })
  assert.equal(describeEngine({ ready: true, protocol: 2 }).scope, 'screen')
})

test('the Windows engine names version 2 of the contract and every ability', () => {
  const source = fs.readFileSync(path.join(ENGINE, 'VoidComputer.cs'), 'utf8')
  assert.match(source, /"ready", true, "protocol", 2, "platform", "win32", "scope", "screen"/)
  const named = /"can", Obj\(([^)]*)\)/.exec(source)[1]
  assert.deepEqual([...named.matchAll(/"(\w+)"/g)].map(m => m[1]), Object.keys(describeEngine({}).can))
})

test('the service never asks for the operating system; only the adapter knows Windows', () => {
  const service = fs.readFileSync(path.join(ENGINE, '..', 'service.mjs'), 'utf8')
  const client = fs.readFileSync(path.join(ENGINE, 'client.mjs'), 'utf8')
  for (const source of [service, client]) assert.doesNotMatch(source, /process\.platform|os\.platform|engine\/windows\.mjs'/)
})

test('an engine that shows only windows: pictures and clicks are for one window of a granted app, nothing is hidden or minimised', async () => {
  const front = { window: MUSIC }
  const cu = setup({
    ready: { protocol: 2, platform: 'linux', scope: 'window', can: {} },
    answers: {
      foreground: () => ({ ...front }),
      capture: r => ({ data: 'cGljdHVyZQ==', x: EDITOR.x, y: EDITOR.y, screenWidth: EDITOR.w, screenHeight: EDITOR.h, width: r.width, height: r.height }),
      patch: { known: true, same: true },
    },
  })
  try {
    const shot = await cu.run('screenshot')
    assert.equal(shot.isError, undefined, words(shot))
    assert.match(words(shot), /The window of Editor, 400×200/)
    assert.doesNotMatch(words(shot), /hidden/)
    // The app in front is not granted: the picture shows the granted one behind it.
    const capture = cu.calls.find(c => c.cmd === 'capture')
    assert.deepEqual([capture.hwnd, capture.width, capture.height], [EDITOR.hwnd, 400, 200])
    // A spot in the picture is a spot in the window.
    assert.equal((await cu.run('left_click', { coordinate: [10, 20] })).isError, undefined)
    assert.equal(cu.calls.find(c => c.cmd === 'patch').hwnd, EDITOR.hwnd)
    const click = cu.calls.find(c => c.cmd === 'click')
    assert.deepEqual([click.x, click.y], [110, 70])
    assert.equal((await cu.run('zoom', { region: [0, 0, 50, 50] })).isError, undefined)
    assert.equal(cu.calls.find(c => c.cmd === 'zoom').hwnd, EDITOR.hwnd)
    // No clipboard: said plainly instead of an engine error.
    for (const name of ['read_clipboard', 'write_clipboard']) assert.match(words(await cu.run(name, { text: 'x' })), /clipboard cannot be used/)
    await cu.svc.release('turn-end')
    for (const cmd of ['hide', 'restore', 'minimize', 'elements', 'settle', 'clipboard-get', 'clipboard-set']) assert.ok(!cu.commands().includes(cmd), cmd)
  } finally {
    await cu.close()
  }
})

test('an engine that shows the screen but cannot hide apps: no picture while an app that is not granted is on it', async () => {
  const open = [EDITOR, MUSIC]
  const cu = setup({ ready: { protocol: 2, platform: 'linux', scope: 'screen', can: { clipboard: true } }, answers: { windows: () => ({ windows: [...open] }) } })
  try {
    const refused = await cu.run('screenshot')
    assert.equal(refused.isError, true)
    assert.match(words(refused), /cannot be hidden/)
    assert.ok(!cu.commands().includes('capture'))
    open.pop()
    assert.equal((await cu.run('screenshot')).isError, undefined)
    open.push(MUSIC)
    assert.equal((await cu.run('zoom', { region: [0, 0, 50, 50] })).isError, true)
    assert.ok(!cu.commands().includes('zoom'))
    assert.ok(!cu.commands().includes('hide'))
  } finally {
    await cu.close()
  }
})

test('building on Windows: one folder per version of the source, older engines go after the build, a failed build says so', async () => {
  const windows = await import('../features/computer-use/engine/windows.mjs')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-windows-'))
  const windir = path.join(root, 'Windows')
  const csc = path.join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  const engines = path.join(root, 'engine')
  const before = { WINDIR: process.env.WINDIR, SystemRoot: process.env.SystemRoot }
  Object.assign(process.env, { WINDIR: windir, SystemRoot: windir })
  try {
    const exe = windows.engineExe(engines)
    assert.equal(path.dirname(path.dirname(exe)), engines)
    assert.equal(windows.outdated(engines), false, 'never set up')
    await assert.rejects(windows.build(engines, { run: async () => ({ code: 0 }) }), /compiler of Windows/)
    fs.mkdirSync(path.dirname(csc), { recursive: true })
    fs.writeFileSync(csc, '')
    fs.mkdirSync(path.join(engines, 'old'), { recursive: true })
    fs.writeFileSync(path.join(engines, 'old', 'VoidComputer.exe'), '')
    assert.equal(windows.outdated(engines), true)
    await assert.rejects(windows.build(engines, { run: async () => ({ code: 1 }) }), /csc exit 1/)
    assert.ok(fs.existsSync(path.join(engines, 'old')), 'a failed build leaves the old engine')
    let built = 0
    const run = async (program, args) => {
      assert.equal(program, csc)
      for (const file of args.filter(a => a.endsWith('.cs'))) assert.ok(fs.existsSync(file), file)
      assert.ok(args.includes(`/out:${exe}`))
      fs.writeFileSync(exe, '')
      return { code: 0 }
    }
    await windows.build(engines, { run, built: () => built++ })
    assert.equal(built, 1)
    assert.deepEqual(fs.readdirSync(engines), [path.basename(path.dirname(exe))])
    assert.equal(windows.outdated(engines), false)
  } finally {
    Object.assign(process.env, before)
    for (const name of Object.keys(before)) if (before[name] === undefined) delete process.env[name]
    fs.rmSync(root, { recursive: true, force: true })
  }
})
