// Computer Use: the contract between the service and an engine (engine/client.mjs), and what the service makes of an
// engine that waits for a quiet screen. The engine here is a stand-in in this process that answers from a table; the real
// one is never started.
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describeEngine } from '../features/computer-use/engine/client.mjs'
import { compiler } from '../features/computer-use/engine/windows.mjs'
import { ownMarks } from '../features/computer-use/marks.mjs'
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
        calls.push(r)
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
    metrics: path.join(dir, 'data', 'metrics.jsonl'),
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

// ---- waiting for a quiet screen ----

const WINDOWS = { protocol: 2, platform: 'win32', scope: 'screen', can: { settle: true, hideOthers: true, clipboard: true } }
const images = result => result.content.filter(c => c.type === 'image').map(c => Buffer.from(c.data, 'base64').toString())
/** The commands that act, wait or look, without the questions in between. */
const story = cu => cu.commands().filter(cmd => /^(click|key|type|scroll|settle|capture|zoom|activate)$/.test(cmd))

test('an action waits until the screen is quiet and brings the new screenshot; the next one clicks by it', async () => {
  let moving = false
  const cu = setup({ ready: WINDOWS, answers: { windows: { windows: [EDITOR] }, settle: () => ({ changed: true, settled: !moving, regions: [] }), patch: { known: true, same: true } }, options: { sameAnswerMs: 0 } })
  try {
    assert.equal((await cu.run('screenshot')).isError, undefined)
    cu.calls.length = 0
    const click = await cu.run('left_click', { coordinate: [10, 20] })
    assert.deepEqual(images(click), ['picture'])
    assert.match(words(click), /^left click at \[10, 20\]\nNew screenshot: Display 1 of 1/)
    assert.doesNotMatch(words(click), /still moving/)
    assert.deepEqual(story(cu), ['click', 'settle', 'capture'])
    const settle = cu.calls.find(c => c.cmd === 'settle')
    assert.deepEqual([settle.display, settle.whole, settle.firstMs, settle.quietMs, settle.timeoutMs, settle.ignore], [0, undefined, 250, 120, 2000, undefined])
    // No screenshot asked for, still one to click by. A screen that keeps moving is said.
    moving = true
    const key = await cu.run('key', { text: 'Return' })
    assert.match(words(key), /still moving/)
    // Only waiting: the picture afterwards, without waiting for quiet on top.
    cu.calls.length = 0
    assert.deepEqual(images(await cu.run('wait', { duration: 0.01 })), ['picture'])
    assert.deepEqual(story(cu), ['capture'])
    // Nothing acted, nothing to show.
    assert.deepEqual(images(await cu.run('cursor_position')), [])
    // One that has not taken the screen does not take it by waiting.
    cu.svc.grant('other', GRANT, {})
    assert.deepEqual(images(await cu.run('wait', { duration: 0 }, 'other')), [])
  } finally {
    await cu.close()
  }
})

test('open_application first: its screenshot is there for the next click, without asking for one', async () => {
  const cu = setup({ ready: WINDOWS, answers: { windows: { windows: [EDITOR] }, settle: { settled: true }, patch: { known: true, same: true } }, options: { sameAnswerMs: 0 } })
  try {
    const opened = await cu.run('open_application', { app: 'Editor' })
    assert.deepEqual(images(opened), ['picture'])
    assert.match(words(opened), /^Editor is in front\.\n/)
    assert.equal((await cu.run('left_click', { coordinate: [10, 20] })).isError, undefined)
  } finally {
    await cu.close()
  }
})

test('a batch waits after each action and ends with a screenshot, also when it asks for none; look "none" leaves it out', async () => {
  const cu = setup({ ready: WINDOWS, answers: { windows: { windows: [EDITOR] }, settle: { settled: true }, patch: { known: true, same: true } } })
  const batch = async (actions, more) => {
    cu.calls.length = 0
    const result = await cu.run('computer_batch', { actions, ...more })
    return [story(cu), images(result), words(result)]
  }
  const click = { action: 'left_click', coordinate: [10, 20] }
  const key = { action: 'key', text: 'ctrl+s' }
  try {
    await cu.run('screenshot')
    const [steps, pictures, said] = await batch([click, key])
    assert.deepEqual(steps, ['click', 'settle', 'key', 'settle', 'capture'])
    assert.deepEqual(pictures, ['picture'])
    assert.match(said, /^1\. left click at \[10, 20\]\n2\. pressed ctrl\+s\nNew screenshot: /)
    // One that ends with a picture of its own gets no second one.
    assert.deepEqual((await batch([click, { action: 'screenshot' }])).slice(0, 2), [['click', 'settle', 'capture'], ['picture']])
    assert.deepEqual((await batch([click, { action: 'zoom', region: [0, 0, 9, 9] }])).slice(0, 2), [['click', 'settle', 'zoom'], ['zoom']])
    // Before a wait it does not wait twice.
    assert.deepEqual((await batch([click, { action: 'wait', duration: 0.01 }])).slice(0, 2), [['click', 'capture'], ['picture']])
    assert.deepEqual((await batch([click, key], { look: 'none' })).slice(0, 2), [['click', 'settle', 'key'], []])
    assert.deepEqual((await batch([{ action: 'cursor_position' }])).slice(0, 2), [[], []])
    const wrong = await cu.run('computer_batch', { actions: [key], look: 'everything' })
    assert.equal(wrong.isError, true)
    assert.match(words(wrong), /look must be/)
  } finally {
    await cu.close()
  }
})

test('what fails after an action is not told as a failed action, so it is not done twice', async () => {
  let broken = 'settle'
  const cu = setup({
    ready: WINDOWS,
    answers: {
      windows: { windows: [EDITOR] },
      settle: () => {
        if (broken === 'settle') throw new Error('no frame')
        return { settled: true }
      },
      capture: r => {
        if (broken === 'capture') throw new Error('The handle is invalid.')
        return { data: 'cGljdHVyZQ==', x: 0, y: 0, screenWidth: 1000, screenHeight: 800, width: r.width, height: r.height }
      },
    },
  })
  try {
    assert.deepEqual(images(await cu.run('key', { text: 'a' })), ['picture'])
    broken = 'capture'
    const key = await cu.run('key', { text: 'b' })
    assert.equal(key.isError, undefined)
    assert.match(words(key), /^pressed b\nNo new screenshot: The handle is invalid\. Take a screenshot/)
  } finally {
    await cu.close()
  }
})

test('Esc while waiting for a quiet screen: the batch ends there, no picture, and the thread is told', async () => {
  for (const eventFirst of [true, false]) {
    const cu = setup({
      ready: WINDOWS,
      answers: {
        windows: { windows: [EDITOR] },
        settle: async () => {
          if (eventFirst) cu.say({ event: 'escape' })
          else setTimeout(() => cu.say({ event: 'escape' }), 20)
          throw new Error('stopped by the user (Esc)')
        },
      },
    })
    try {
      const result = await cu.run('computer_batch', { actions: [{ action: 'key', text: 'a' }, { action: 'key', text: 'b' }] })
      assert.equal(result.isError, true)
      assert.match(words(result), /stopped computer use with Esc/)
      await new Promise(resolve => setTimeout(resolve, 60))
      assert.equal(cu.svc.holder, null)
      assert.deepEqual(story(cu), ['key', 'settle'])
      assert.match(words(await cu.run('key', { text: 'c' })), /stopped computer use with Esc/)
      assert.deepEqual(story(cu), ['key', 'settle'])
    } finally {
      await cu.close()
    }
  }
})

test('the self-test finds an engine whose waiting is broken; an Esc before it is no fault', async () => {
  let error = null
  const settle = () => {
    if (error) throw new Error(error)
    return { settled: true }
  }
  const cu = setup({ ready: WINDOWS, answers: { settle } })
  try {
    assert.deepEqual(await cu.svc.selfTest(), { screens: 1, capture: true })
    assert.ok(cu.commands().includes('settle'))
    error = 'stopped by the user (Esc)'
    assert.equal((await cu.svc.selfTest()).capture, true)
    error = 'no frame'
    await assert.rejects(cu.svc.selfTest(), /no frame/)
  } finally {
    await cu.close()
  }
})

test('hidden apps: the first look waits for the whole display instead of a fixed time; a started app is noticed quickly', async () => {
  let started = 0
  const BROWSER = { hwnd: 9, exe: 'browser.exe', description: 'Browser', class: 'B', path: 'C:/Apps/browser.exe', title: 'Browser' }
  const cu = setup({
    ready: WINDOWS,
    answers: {
      windows: () => ({ windows: [EDITOR, ...(cu.commands().includes('hide') ? [] : [MUSIC]), ...(started && performance.now() - started > 120 ? [BROWSER] : [])] }),
      settle: { settled: true },
      launch: () => void (started = performance.now()),
    },
  })
  try {
    cu.svc.grant('t', [{ found: true, name: 'Browser', exes: ['browser.exe'], tier: 'full', launch: 'browser' }], {})
    await cu.run('screenshot')
    assert.deepEqual(cu.commands().filter(c => /hide|settle|capture/.test(c)), ['hide', 'settle', 'capture'])
    const settle = cu.calls.find(c => c.cmd === 'settle')
    assert.equal(settle.whole, true)
    assert.ok(settle.timeoutMs <= 1000)
    const result = await cu.run('open_application', { app: 'Browser' })
    assert.match(words(result), /^Browser is open\.\n/)
    const asked = cu.commands()
    assert.equal(cu.calls.find(c => c.cmd === 'activate').hwnd, 9)
    // Its window is there after 120 ms; looking every 250 ms would find it at the first try.
    assert.ok(asked.slice(asked.indexOf('launch'), asked.indexOf('activate')).filter(cmd => cmd === 'windows').length >= 2)
  } finally {
    await cu.close()
  }
})

test('shown when sharing: Void Code\'s own marks and its small window do not keep the screen from being quiet', async () => {
  const OWN = { hwnd: 40, exe: 'Void Code.exe', description: 'Void Code', class: 'Chrome_WidgetWin_1', path: process.execPath, title: 'Void Code' }
  const OVERLAY = { ...OWN, hwnd: 41, title: 'Void Code Computer Use' }
  for (const shared of [true, false]) {
    const cu = setup({ ready: WINDOWS, answers: { windows: { windows: [OWN, OVERLAY, EDITOR] }, settle: { settled: true } }, options: { compact: () => true, shared: () => shared } })
    // The overlay in the desktop window: without it nothing is drawn.
    const server = cu.svc.listen(0)
    await new Promise(resolve => server.once('listening', resolve))
    const overlay = await fetch(`http://127.0.0.1:${server.address().port}/v1/overlay`, { headers: { 'x-void-token': cu.svc.token } })
    try {
      await cu.run('screenshot')
      await cu.run('left_click', { coordinate: [500, 400] })
      const settle = cu.calls.find(c => c.cmd === 'settle')
      assert.deepEqual(settle.ignoreWindows, shared ? [40] : undefined)
      // The overlay covers the display, so it must never be left out as a window.
      const cursor = shared ? settle.ignore.at(-1) : null
      if (shared) assert.ok(settle.ignore.length === 6 && cursor[0] < 500 && cursor[0] + cursor[2] > 800 && cursor[1] < 400, JSON.stringify(settle.ignore))
      else assert.equal(settle.ignore, undefined)
      assert.ok(!cu.commands().includes('hide'))
    } finally {
      await overlay.body.cancel()
      server.close()
      await cu.close()
    }
  }
})

test('the parts Void Code\'s marks take: edges, bar and cursor on any display and scale, as large as the page draws them', () => {
  const display = { x: 100, y: 0, w: 2000, h: 1000, scale: 1, primary: true }
  const inside = (parts, x, y) => parts.some(p => x >= p[0] && y >= p[1] && x < p[0] + p[2] && y < p[1] + p[3])
  const calm = ownMarks({ display })
  for (const [x, y] of [[100, 500], [2099, 500], [900, 0], [900, 999], [1100, 40]]) assert.ok(inside(calm, x, y), `${x},${y}`)
  for (const [x, y] of [[300, 200], [1100, 500], [600, 60]]) assert.ok(!inside(calm, x, y), `${x},${y}`)
  // At the start the bar comes up in the middle.
  assert.ok(inside(ownMarks({ display, sinceMs: 300 }), 1100, 500))
  assert.ok(!inside(ownMarks({ display: { ...display, primary: false } }), 1100, 55))
  assert.ok(inside(ownMarks({ display, cursor: { x: 700, y: 300 } }), 1000, 340))
  assert.ok(!inside(calm, 160, 500) && inside(ownMarks({ display: { ...display, scale: 2 } }), 160, 500))

  const page = fs.readFileSync(path.join(ENGINE, '..', 'overlay.cjs'), 'utf8')
  const number = pattern => Number(pattern.exec(page)[1])
  const [left, top, edge] = [calm[2], calm[0], calm[0][3]]
  assert.deepEqual([left[2], top[3]], [edge, edge])
  const glow = /inset 0 0 (\d+)px (\d+)px/.exec(page)
  assert.ok(Number(glow[1]) + Number(glow[2]) <= edge, 'glow')
  const [cx, , cw, ch] = ownMarks({ display, cursor: { x: 0, y: 0 } }).at(-1)
  assert.ok(number(/tag\.style\.left = \(x \+ (\d+)\)/) + number(/max-width:(\d+)px/) <= cx + cw, 'label')
  assert.ok((number(/\.ring\{position:fixed;width:(\d+)px/) * 3.2) / 2 <= -cx && ch >= 2 * -cx, 'ring')
  assert.ok(number(/\.settled \.pill\{opacity:1;top:(\d+)px/) + 50 <= calm[4][3], 'bar')
})

test('a click of the same answer is checked against the screenshot the model knew, not the one that came along since', async () => {
  // The engine as VoidComputer.cs keeps its pictures; `screen` is what the spot looks like.
  let screen = 'form'
  let last = null
  let held = null
  const seen = number => {
    if (number && held?.number === number) [last, held] = [held.screen, null]
  }
  const cu = setup({
    ready: WINDOWS,
    answers: {
      windows: { windows: [EDITOR] },
      settle: { settled: true },
      click: () => void (screen = screen === 'form' ? 'dialog' : 'saved'),
      capture: r => {
        seen(r.seen)
        held = r.hold ? { number: r.hold, screen } : null
        if (!r.hold) last = screen
        return { data: Buffer.from(screen).toString('base64'), x: 0, y: 0, screenWidth: 1000, screenHeight: 800, width: r.width, height: r.height }
      },
      patch: r => {
        seen(r.seen)
        return { known: last !== null, same: last === screen }
      },
    },
    options: { sameAnswerMs: 400 },
  })
  const click = () => cu.run('left_click', { coordinate: [10, 20] })
  const think = () => new Promise(resolve => setTimeout(resolve, 450))
  try {
    await cu.run('screenshot')
    // Two clicks in one answer, meant for the form: the first opens a dialog at that spot. Sent at once or one by one.
    const [first, second] = await Promise.all([click(), click()])
    assert.deepEqual(images(first), ['dialog'])
    assert.equal(second.isError, true)
    assert.match(words(second), /screen changed at that spot/)
    assert.equal((await click()).isError, true, 'right on the heels of the last result')
    assert.equal(screen, 'dialog')
    // The next answer knows the dialog.
    await think()
    assert.deepEqual(images(await click()), ['saved'])
    // Something else changed the spot since: refused, as before.
    await think()
    screen = 'error'
    assert.equal((await click()).isError, true)
  } finally {
    await cu.close()
  }
})

test('the measurements name the time spent waiting for a quiet screen', async () => {
  const { analyze, parseLines, report } = await import('../../tools/computer-use-timing.mjs')
  const cu = setup({ ready: WINDOWS, answers: { windows: { windows: [EDITOR] }, settle: () => new Promise(resolve => setTimeout(resolve, 60, { settled: true })) } })
  try {
    await cu.run('key', { text: 'a' })
    await cu.svc.metricsWritten()
    const [line] = parseLines(fs.readFileSync(cu.metrics, 'utf8'))
    assert.ok(line.settleMs >= 55 && line.settleMs <= line.ms, JSON.stringify(line))
    assert.equal(line.imageBytes, 7)
    assert.match(report([analyze([line])]), /waiting for a quiet screen +0\.1 s/)
  } finally {
    await cu.close()
  }
})

// Runs a program of tests in C#, built from the engine's files and one of fixtures/. It prints "ok <name>" per case.
async function runCSharp(fixture, { files, references, main }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-csharp-'))
  const run = (program, args) => new Promise(resolve => execFile(program, args, { windowsHide: true, timeout: 90_000 }, (error, stdout) => resolve({ code: error ? (error.code ?? 1) : 0, stdout })))
  try {
    const exe = path.join(dir, fixture.replace('.cs', '.exe'))
    const args = ['/nologo', '/warnaserror', '/target:exe', ...(main ? [`/main:${main}`] : []), ...references.map(r => `/r:${r}`), `/out:${exe}`]
    const build = await run(compiler(), [...args, ...files.map(name => path.join(ENGINE, name)), path.join(import.meta.dirname, 'fixtures', fixture)])
    assert.equal(build.code, 0, build.stdout)
    const tests = await run(exe, [])
    assert.equal(tests.code, 0, tests.stdout)
    return tests.stdout.split('\n').filter(line => line.startsWith('ok ')).length
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
const needsCompiler = { skip: compiler() ? false : 'needs the C# compiler of Windows' }

test('when the screen is quiet: the arithmetic of the engine, without a screen (engine/Settle.cs)', needsCompiler, async () => {
  assert.ok((await runCSharp('SettleTest.cs', { files: ['Settle.cs'], references: ['System.Drawing.dll'] })) >= 15)
})

test('buttons and fields: what is on the list, what a name means and when a click is refused, without a screen (engine/Elements.cs)', needsCompiler, async () => {
  assert.ok((await runCSharp('ElementsTest.cs', { files: ['Elements.cs'], references: ['System.Drawing.dll'] })) >= 25)
})

// Windows' own library reads elements that exist only inside the test program; no window, no screen, and the engine's
// Main is never run.
test('buttons and fields: asking through the UI Automation of Windows (engine/UiaElements.cs)', needsCompiler, async () => {
  const { SOURCES, references } = await import('../features/computer-use/engine/windows.mjs')
  assert.ok((await runCSharp('UiaElementsTest.cs', { files: SOURCES, references: references(compiler()), main: 'VoidCode.ComputerUse.UiaElementsTest' })) >= 10)
})

test('the Windows engine compiles with the compiler of Windows, all its files together; it is not started', needsCompiler, async () => {
  const windows = await import('../features/computer-use/engine/windows.mjs')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-compile-'))
  const run = (program, args, { cwd }) => new Promise(resolve => execFile(program, args, { cwd, windowsHide: true }, (error, stdout) => resolve({ code: error ? (error.code ?? 1) : 0, stdout })))
  try {
    await windows.build(root, { run })
    assert.ok(fs.statSync(windows.engineExe(root)).size > 10_000)
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
