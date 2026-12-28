// The extension host (void/extensions/host.mjs): switch, checks, setup steps, local service.
//   node --test void/tests/extensions.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import { createHost, listen, allowedOrigin } from '../extensions/host.mjs'
import { isSupported } from '../extensions/platform.mjs'
import * as runtime from '../extensions/runtime.mjs'
import { ask } from '../../tools/lib/ask.mjs'

function fixture(source, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-ext-'))
  const dir = path.join(root, 'features', 'demo')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'extension.mjs'), source)
  const host = createHost({
    featuresDir: path.join(root, 'features'),
    features: [{ id: 'demo', extension: 'extension.mjs', name: 'Demo', description: { en: 'Demo', de: 'Demo' } }],
    stateFile: path.join(root, 'state.json'),
    ...options,
  })
  return { root, host }
}

// A demo extension: "tool" is missing until the install step ran; the state lives in a global so the test can see it.
const DEMO = `
globalThis.demo = { installed: false, ran: [], enabledCalls: [] }
export default {
  version: '1.2.3',
  defaultEnabled: () => false,
  async checks() {
    return [
      { id: 'tool', required: true, state: globalThis.demo.installed ? 'ok' : 'missing', action: 'install', title: { en: 'Tool' } },
      { id: 'extra', required: false, state: 'skipped', title: { en: 'Extra' } },
    ]
  },
  onEnabledChange(ctx, on) { globalThis.demo.enabledCalls.push(on) },
  actions: {
    install: { label: { en: 'Install' }, async run(ctx, op) { op.log('installing'); globalThis.demo.ran.push('install'); globalThis.demo.installed = true } },
    broken: { label: { en: 'Broken' }, async run() { throw Object.assign(new Error('nope'), { userMessage: { en: 'It broke', de: 'Kaputt' } }) } },
    hidden: { label: { en: 'Hidden' }, available: view => view.enabled, async run() {} },
  },
}
`

const settle = async host => {
  for (let i = 0; i < 100; i++) {
    const [, body] = await host.handle('GET', '/v1/extensions/demo')
    if (body.extension.operation?.phase !== 'running') return body.extension
    await new Promise(r => setTimeout(r, 10))
  }
  throw new Error('operation did not finish')
}

test('lists an extension with its checks and remembers the first switch value', async () => {
  const { root, host } = fixture(DEMO)
  await host.load()
  const [status, body] = await host.handle('GET', '/v1/extensions')
  assert.equal(status, 200)
  const ext = body.extensions[0]
  assert.equal(ext.id, 'demo')
  assert.equal(ext.version, '1.2.3')
  assert.equal(ext.enabled, false)
  assert.equal(ext.ready, false)
  assert.deepEqual(ext.checks.map(c => c.state), ['missing', 'skipped'])
  assert.deepEqual(ext.actions.map(a => a.id), ['install', 'broken'])
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8')).extensions.demo.enabled, false)
})

test('refuses to switch on before setup, then setup fixes the missing check and the switch works', async () => {
  const { host } = fixture(DEMO)
  await host.load()
  const [refused, body] = await host.handle('POST', '/v1/extensions/demo/enabled', { enabled: true })
  assert.equal(refused, 409)
  assert.equal(body.error, 'setup-required')

  const [started] = await host.handle('POST', '/v1/extensions/demo/actions/setup')
  assert.equal(started, 200)
  const done = await settle(host)
  assert.equal(done.operation.phase, 'done')
  assert.deepEqual(globalThis.demo.ran, ['install'])
  assert.ok(done.operation.log.includes('installing'))
  assert.equal(done.ready, true)

  const [ok, on] = await host.handle('POST', '/v1/extensions/demo/enabled', { enabled: true })
  assert.equal(ok, 200)
  assert.equal(on.extension.enabled, true)
  assert.ok(on.extension.actions.some(a => a.id === 'hidden'))
  await host.handle('POST', '/v1/extensions/demo/enabled', { enabled: false })
  assert.deepEqual(globalThis.demo.enabledCalls, [true, false])
})

test('a failing step reports its message and leaves the switch alone', async () => {
  const { host } = fixture(DEMO)
  await host.load()
  await host.handle('POST', '/v1/extensions/demo/actions/broken')
  const ext = await settle(host)
  assert.equal(ext.operation.phase, 'failed')
  assert.deepEqual(ext.operation.message, { en: 'It broke', de: 'Kaputt' })
  assert.equal(ext.enabled, false)
})

test('one step at a time, unknown steps and extensions are refused', async () => {
  const { host } = fixture(DEMO)
  await host.load()
  assert.equal((await host.handle('POST', '/v1/extensions/demo/actions/nope'))[0], 409)
  assert.equal((await host.handle('GET', '/v1/extensions/other'))[0], 404)
  const [first] = await host.handle('POST', '/v1/extensions/demo/actions/setup')
  const [second, body] = await host.handle('POST', '/v1/extensions/demo/actions/setup')
  assert.equal(first, 200)
  assert.equal(second, 409)
  assert.equal(body.error, 'busy')
  await settle(host)
})

test('an extension that fails to load is listed with its error and cannot be switched on', async () => {
  const { host } = fixture('throw new Error("broken on purpose")')
  await host.load()
  const [, body] = await host.handle('GET', '/v1/extensions')
  assert.match(body.extensions[0].loadError, /broken on purpose/)
  assert.equal((await host.handle('POST', '/v1/extensions/demo/enabled', { enabled: true }))[0], 409)
})

test('the local service answers the Void Code window and refuses other web pages', async () => {
  assert.equal(allowedOrigin('t3code://app'), 't3code://app')
  assert.equal(allowedOrigin('http://127.0.0.1:5173'), 'http://127.0.0.1:5173')
  assert.equal(allowedOrigin('https://evil.example'), null)
  const { host } = fixture(DEMO)
  await host.load()
  const server = listen(host, 0)
  await new Promise(r => server.once('listening', r))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const own = await fetch(`${base}/v1/extensions`)
    assert.equal(own.status, 200)
    assert.equal(own.headers.get('access-control-allow-origin'), 't3code://app')
    const foreign = await fetch(`${base}/v1/extensions/demo/actions/setup`, { method: 'POST', headers: { Origin: 'https://evil.example' } })
    assert.equal(foreign.status, 403)
    assert.equal(globalThis.demo.ran.length, 0)
  } finally {
    server.close()
  }
})

test('the Token Optimizer bar service answers "off" while the switch is off and serves no script or dashboard', async () => {
  const { startBridge } = await import('../features/token-optimizer/bridge.mjs')
  let on = false
  const server = startBridge({ enabled: () => on, port: 0 })
  await new Promise(r => server.once('listening', r))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    assert.deepEqual(await (await fetch(`${base}/status`)).json(), { ok: true, enabled: false })
    assert.equal((await fetch(`${base}/dashboard`, { method: 'POST' })).status, 404)
    // T3 Code's limit sources page gets no accounts while the extension is off.
    assert.deepEqual(await (await fetch(`${base}/quota`)).json(), { version: 1, accounts: [] })
    // The bar is built into the window now; the service serves no script and opens no dashboard.
    assert.equal((await fetch(`${base}/bar.js`)).status, 404)
    on = true
    assert.equal((await fetch(`${base}/dashboard`, { method: 'POST' })).status, 404)
    assert.equal((await fetch(`${base}/status`, { headers: { Origin: 'https://evil.example' } })).status, 403)
  } finally {
    server.close()
  }
})

test('the page sees the new checks the moment a step is done, even with slow checks running alongside', async () => {
  // Checks take a while (Python, the Claude CLI and the self-test do); the page polls the whole time.
  const { host } = fixture(DEMO.replace('async checks() {', 'async checks() {\n    await new Promise(r => setTimeout(r, 60))'))
  await host.load()
  await host.handle('GET', '/v1/extensions')
  await host.handle('POST', '/v1/extensions/demo/actions/install')
  // A poll that starts a check while the step still runs must not leave its old answer behind.
  void host.handle('POST', '/v1/extensions/demo/check')
  for (let i = 0; i < 200; i++) {
    const [, body] = await host.handle('GET', '/v1/extensions')
    const ext = body.extensions[0]
    if (ext.operation?.phase !== 'running') {
      assert.equal(ext.operation.phase, 'done')
      assert.equal(ext.checks[0].state, 'ok', 'still the checks from before the step')
      assert.equal(ext.ready, true)
      return
    }
    await new Promise(r => setTimeout(r, 5))
  }
  assert.fail('the step did not finish')
})

test('the settings pages of the features open at once: old checks are renewed in the background, not before the answer', async () => {
  // The real checks take seconds (the Claude CLI, the self-test); every visit to the page used to wait for them.
  const { host } = fixture(
    DEMO.replace('async checks() {', 'async checks() {\n    globalThis.demo.checks = (globalThis.demo.checks ?? 0) + 1\n    await new Promise(r => setTimeout(r, globalThis.demo.slow ?? 0))'),
    { checksFreshMs: 0 },
  )
  await host.load()
  // Never checked since the start: this one answer waits for the first checks.
  const [, first] = await host.handle('GET', '/v1/extensions')
  assert.equal(first.extensions[0].checks[0].state, 'missing')
  assert.equal(first.extensions[0].checking, false)
  globalThis.demo.slow = 400
  globalThis.demo.installed = true
  const started = Date.now()
  const [, again] = await host.handle('GET', '/v1/extensions')
  assert.ok(Date.now() - started < 200, `the answer waited ${Date.now() - started} ms for the checks`)
  assert.equal(again.extensions[0].checks[0].state, 'missing', 'what was known, while the new checks run')
  assert.equal(again.extensions[0].checking, true, 'the page learns that new checks are coming')
  const [, single] = await host.handle('GET', '/v1/extensions/demo')
  assert.equal(single.extension.checking, true)
  assert.equal(globalThis.demo.checks, 2, 'one background check at a time')
  await new Promise(r => setTimeout(r, 500))
  globalThis.demo.slow = 0
  const [, later] = await host.handle('GET', '/v1/extensions')
  assert.equal(later.extensions[0].checks[0].state, 'ok', 'the next poll has the new checks')
  assert.equal(later.extensions[0].ready, true)
  await host.warmUp()
})

test('switching on still checks first, also with known checks', async () => {
  const { host } = fixture(DEMO, { checksFreshMs: 60_000 })
  await host.load()
  await host.handle('GET', '/v1/extensions')
  globalThis.demo.installed = true
  const [status, body] = await host.handle('POST', '/v1/extensions/demo/enabled', { enabled: true })
  assert.equal(status, 200)
  assert.equal(body.extension.enabled, true)
})

test('every shipped extension module loads (a syntax error would only show up in the built app)', async () => {
  const featuresDir = path.join(import.meta.dirname, '..', 'features')
  const { pathToFileURL } = await import('node:url')
  for (const id of fs.readdirSync(featuresDir)) {
    const metaFile = path.join(featuresDir, id, 'feature.json')
    if (!fs.existsSync(metaFile)) continue
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'))
    if (!meta.extension) continue
    const mod = (await import(pathToFileURL(path.join(featuresDir, id, meta.extension)).href)).default
    assert.equal(typeof mod, 'object', `${id}: no default export`)
    assert.ok(mod.actions === undefined || typeof mod.actions === 'object', `${id}: actions`)
  }
})

test("every shipped desktop module loads in Electron's main process (boot.cjs only logs its error, so a broken one would ship)", async () => {
  const featuresDir = path.join(import.meta.dirname, '..', 'features')
  const { createRequire } = await import('node:module')
  const require = createRequire(import.meta.url)
  const Module = require('node:module')
  // A stand-in for 'electron': every property, call and `new` gives the stand-in again; nothing ever happens.
  const inert = new Proxy(function () {}, { get: () => inert, apply: () => inert, construct: () => inert })
  const original = Module._load
  Module._load = function (request, ...rest) {
    return request === 'electron' ? inert : original.call(this, request, ...rest)
  }
  let checked = 0
  try {
    for (const id of fs.readdirSync(featuresDir)) {
      const metaFile = path.join(featuresDir, id, 'feature.json')
      if (!fs.existsSync(metaFile)) continue
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'))
      if (!meta.desktop) continue
      const file = path.join(featuresDir, id, meta.desktop)
      assert.doesNotThrow(() => require(file), `${id}: ${meta.desktop}`)
      checked++
    }
  } finally {
    Module._load = original
  }
  assert.ok(checked >= 1, 'Computer Use has a desktop module')
})

test("an extension's on/off options: listed with their default, changed through the host, read through ctx", async () => {
  const { root, host } = fixture(`
globalThis.optionDemo = { changes: [], ctx: null }
export default {
  start(ctx) { globalThis.optionDemo.ctx = ctx },
  options: [{ id: 'compact', label: { en: 'Compact' }, default: false }, { id: 'loud', label: { en: 'Loud' }, default: true }],
  onOptionChange(ctx, id, value) { globalThis.optionDemo.changes.push([id, value]) },
}
`)
  await host.load()
  const list = async () => (await host.handle('GET', '/v1/extensions'))[1].extensions[0].options
  assert.deepEqual((await list()).map(o => [o.id, o.value]), [['compact', false], ['loud', true]])
  assert.equal(globalThis.optionDemo.ctx.option('compact'), false)
  const [status] = await host.handle('POST', '/v1/extensions/demo/options', { id: 'compact', value: true })
  assert.equal(status, 200)
  assert.equal(globalThis.optionDemo.ctx.option('compact'), true)
  assert.deepEqual(globalThis.optionDemo.changes, [['compact', true]])
  assert.deepEqual((await list()).map(o => [o.id, o.value]), [['compact', true], ['loud', true]])
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8')).extensions.demo.options.compact, true)
  const [refused] = await host.handle('POST', '/v1/extensions/demo/options', { id: 'nope', value: true })
  assert.equal(refused, 409)
})

test('a .cmd program in a folder with a space starts, and its arguments arrive whole (npm-installed Claude under C:\\Users\\John Doe)', async () => {
  const runtime = await import('../extensions/runtime.mjs')
  assert.equal(runtime.cmdLine('C:\\Users\\John Doe\\npm\\claude.cmd', ['plugin', 'list', '--json']), '""C:\\Users\\John Doe\\npm\\claude.cmd" plugin list --json"')
  if (process.platform !== 'win32') return
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void cmd '))
  try {
    const cmd = path.join(dir, 'echo args.cmd')
    fs.writeFileSync(cmd, '@echo off\r\necho [%~1] [%~2] [%~3]\r\n')
    const r = await runtime.run(cmd, ['plugin', 'marketplace', path.join(dir, 'market place')])
    assert.equal(r.code, 0, r.stderr)
    assert.equal(r.stdout.trim(), `[plugin] [marketplace] [${path.join(dir, 'market place')}]`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// A request as a browser sends it after DNS rebinding: same-origin, so no Origin, but the page's own name as Host.
async function statusWithHost(port, pathname, host) {
  const http = await import('node:http')
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: pathname, headers: { Host: host } }, res => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
  })
}

test('the local services refuse requests for another host name (DNS rebinding) and answer 127.0.0.1 and localhost', async () => {
  const { startBridge } = await import('../features/token-optimizer/bridge.mjs')
  const { createService } = await import('../features/computer-use/service.mjs')
  const { host } = fixture(DEMO)
  await host.load()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-host-'))
  const svc = createService({ engineExe: () => path.join(dir, 'none.exe'), enabled: () => true, dataDir: dir, t3Db: null })
  const servers = [
    [listen(host, 0), '/v1/extensions'],
    [startBridge({ enabled: () => false, port: 0 }), '/status'],
    [svc.listen(0), '/v1/health'],
  ]
  try {
    for (const [server, pathname] of servers) {
      if (!server.listening) await new Promise(r => server.once('listening', r))
      const port = server.address().port
      assert.equal(await statusWithHost(port, pathname, `evil.example:${port}`), 403, pathname)
      assert.equal(await statusWithHost(port, pathname, `127.0.0.1:${port}`), 200, pathname)
      assert.equal(await statusWithHost(port, pathname, `localhost:${port}`), 200, pathname)
    }
    assert.equal(globalThis.demo.ran.length, 0)
  } finally {
    for (const [server] of servers) server.close()
    svc.stopEngine()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('Computer Use serves app icons only for apps a request for access found, so web pages cannot probe for programs', async () => {
  const { createService } = await import('../features/computer-use/service.mjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-icon-'))
  // An engine file that exists: without the check the service would start it and ask it for the icon.
  const exe = path.join(dir, 'engine.exe')
  fs.writeFileSync(exe, '')
  let started = 0
  const spawnEngine = () => {
    started++
    throw new Error('no engine in this test')
  }
  const svc = createService({ engineExe: () => exe, spawnEngine, enabled: () => true, dataDir: path.join(dir, 'data'), t3Db: null })
  const server = svc.listen(0)
  await new Promise(r => server.once('listening', r))
  try {
    const target = encodeURIComponent('C:\\Users\\someone\\AppData\\Local\\Secret\\secret.exe')
    const r = await fetch(`http://127.0.0.1:${server.address().port}/v1/icon?target=${target}`)
    assert.equal(r.status, 404)
    assert.equal(started, 0, 'the engine is not even started')
  } finally {
    server.close()
    svc.stopEngine()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('feature.json "panel" reaches the page as a plain name; anything else is left out (the window has a fixed list)', async () => {
  const list = async features => {
    const { host } = fixture('export default { defaultEnabled: () => false }', { features })
    await host.load()
    return (await host.handle('GET', '/v1/extensions'))[1].extensions.map(e => e.panel)
  }
  const meta = over => ({ id: 'demo', extension: 'extension.mjs', name: 'Demo', description: { en: 'Demo' }, ...over })
  assert.deepEqual(await list([meta({ panel: 'telegram' })]), ['telegram'])
  assert.deepEqual(await list([meta({})]), [null])
  for (const panel of ['../x', '<b>', 'Telegram', 42, { name: 'telegram' }, '', 'a'.repeat(40)]) {
    assert.deepEqual(await list([meta({ panel })]), [null], `panel ${JSON.stringify(panel)}`)
  }
  // The shipped Telegram feature asks for its own panel; the window maps that name (ExtensionsSettingsPanel.tsx).
  const shipped = JSON.parse(fs.readFileSync(new URL('../features/telegram/feature.json', import.meta.url), 'utf8'))
  assert.equal(shipped.panel, 'telegram')
})

// ---- nothing waits for ever ----

/** A host with several extensions, { id: source }. Its time limits are unref'd, so the test itself stays awake. */
function several(t, sources, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-ext-'))
  for (const [id, source] of Object.entries(sources)) {
    fs.mkdirSync(path.join(root, 'features', id), { recursive: true })
    fs.writeFileSync(path.join(root, 'features', id, 'extension.mjs'), source)
  }
  const awake = setInterval(() => {}, 1000)
  t.after(() => clearInterval(awake))
  const stateFile = path.join(root, 'state.json')
  if (options.state) fs.writeFileSync(stateFile, JSON.stringify({ version: 1, extensions: options.state }))
  const host = createHost({
    featuresDir: path.join(root, 'features'),
    features: Object.keys(sources).map(id => ({ id, extension: 'extension.mjs', name: id, description: { en: id } })),
    stateFile,
    ...options,
    limits: { answer: 10_000, start: 10_000, checks: 10_000, change: 10_000, retry: 10_000, ...options.limits },
  })
  const list = async () => Object.fromEntries((await host.handle('GET', '/v1/extensions'))[1].extensions.map(e => [e.id, e]))
  return { host, stateFile, list }
}
const eventually = async (what, fn, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 10))) {
    const value = await fn()
    if (value) return value
  }
  throw new Error(`not within ${ms} ms: ${what}`)
}
const isRunning = pid => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const FINE = `export default { async checks() { return [{ id: 'tool', required: true, state: 'ok', title: { en: 'Tool' } }] } }`
// Its checks wait for globalThis.sticky[id].gate, a promise or nothing.
const STICKY = id => `
globalThis.sticky ??= {}
const mine = (globalThis.sticky.${id} = { asked: 0, open: 0, gate: null, state: 'ok' })
export default {
  async checks() {
    mine.asked++
    mine.open++
    await mine.gate
    mine.open--
    return [{ id: 'tool', required: true, state: mine.state, title: { en: 'Tool' } }]
  },
  actions: { long: { label: { en: 'Long' }, async run() { await new Promise(r => setTimeout(r, 300)) } } },
}`
const never = () => new Promise(() => {})
const gate = () => {
  let open
  const promise = new Promise(resolve => (open = resolve))
  return Object.assign(promise, { open })
}

/** A program that starts another one, which writes its process id to a file and keeps the output open for a minute. */
function nest(stays) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'void-run-')), 'pid')
  const inner = `require('fs').writeFileSync(${JSON.stringify(file)}, String(process.pid)); setTimeout(() => {}, 60000)`
  const outer = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(inner)}], { stdio: 'inherit', detached: true, windowsHide: true }).unref()
console.log('hello')
const look = setInterval(() => { if (require('fs').existsSync(${JSON.stringify(file)})) { clearInterval(look)${stays ? '; setInterval(() => {}, 1000)' : ''} } }, 20)`
  return { args: ['-e', outer], inner: () => Number(fs.readFileSync(file, 'utf8')) }
}

test('a program that does not end is given up at its time limit, with everything it started, also when that holds the output', async t => {
  const { spawn } = await import('node:child_process')
  // Another program of this computer, which nobody asked to end.
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true })
  t.after(() => other.kill())
  const { args, inner } = nest(true)
  const started = Date.now()
  const { value: r, timedOut } = await runtime.watchPrograms(() => runtime.run(process.execPath, args, { timeoutMs: 4000 }))
  assert.ok(Date.now() - started < 30_000, `it took ${Date.now() - started} ms`)
  assert.equal(r.timedOut, true)
  assert.equal(r.code, null)
  assert.equal(r.missing, false)
  assert.equal(r.stdout.trim(), 'hello', 'what it said until then is kept')
  assert.match(r.stderr, /no answer within/)
  assert.equal(timedOut, 1, 'and it is counted, so that nobody takes it for a missing program')
  const pid = inner()
  t.after(() => isRunning(pid) && process.kill(pid))
  if (process.platform === 'win32') await eventually('the end of the program below it', () => !isRunning(pid), 30_000)
  assert.equal(isRunning(other.pid), true, 'other programs go on')
})

test('a .cmd whose program hangs comes back too (npm-installed Claude)', { skip: process.platform !== 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-run-'))
  const cmd = path.join(dir, 'hang.cmd')
  fs.writeFileSync(cmd, `@echo off\r\n"${process.execPath}" -e "require('fs').writeFileSync('pid', String(process.pid)); setTimeout(() => {}, 60000)"\r\necho went on > after\r\n`)
  const r = await runtime.run(cmd, [], { cwd: dir, timeoutMs: 4000 })
  assert.equal(r.timedOut, true)
  const pid = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8'))
  await eventually('the end of its program', () => !isRunning(pid), 30_000)
  assert.equal(fs.existsSync(path.join(dir, 'after')), false, 'the script itself ended first')
})

test('a program that ended counts, also when something it left running holds its output; that goes on', async t => {
  const before = runtime.runTimings.leftoverMs
  runtime.runTimings.leftoverMs = 200
  t.after(() => (runtime.runTimings.leftoverMs = before))
  const { args, inner } = nest(false)
  const r = await runtime.run(process.execPath, args, { timeoutMs: 50_000 })
  const pid = inner()
  t.after(() => process.kill(pid))
  assert.deepEqual([r.code, r.timedOut, r.stdout.trim()], [0, false, 'hello'])
  assert.equal(isRunning(pid), true)
})

test('what waits in the output is read before a program counts as silent, also when this server was busy for a while', async t => {
  const before = runtime.runTimings.leftoverMs
  runtime.runTimings.leftoverMs = 1000
  t.after(() => (runtime.runTimings.leftoverMs = before))
  const said = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'void-run-')), 'said')
  const inner = `setTimeout(() => { require('fs').writeSync(1, 'later'); require('fs').writeFileSync(${JSON.stringify(said)}, '') }, 1500)`
  const outer = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(inner)}], { stdio: 'inherit', detached: true, windowsHide: true }).unref(); console.log('hello')`
  const busy = () => {
    for (const end = Date.now() + 20_000; Date.now() < end && !fs.existsSync(said); ) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
  }
  const r = await runtime.run(process.execPath, ['-e', outer], { timeoutMs: 50_000, onLine: line => line === 'hello' && setTimeout(() => setImmediate(busy), 300) })
  assert.deepEqual([r.code, r.stdout.split(/\r?\n/)], [0, ['hello', 'later']])
})

test('a program that ended in time counts, also when this server was too busy to notice before the time limit', async () => {
  const said = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'void-run-')), 'said')
  const code = `require('fs').writeSync(1, 'done'); require('fs').writeFileSync(${JSON.stringify(said)}, ''); process.exit(3)`
  const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  const running = runtime.run(process.execPath, ['-e', code], { timeoutMs: 200 })
  for (const end = Date.now() + 30_000; Date.now() < end && !fs.existsSync(said); ) pause(20)
  pause(1000)
  const r = await running
  assert.deepEqual([r.code, r.timedOut, r.stdout], [3, false, 'done'])
})

test('a check that never ends holds up nobody: the others are there, the page says so, and it is tried again without piling up', async t => {
  const { host, list } = several(t, { stuck: STICKY('stuck'), fine: FINE }, { limits: { answer: 150, checks: 1000, retry: 20 } })
  await host.load()
  globalThis.sticky.stuck.gate = never()
  const first = await list()
  assert.equal(first.fine.ready, true)
  assert.equal(first.fine.checks[0].state, 'ok')
  assert.equal(first.stuck.ready, false)
  assert.equal(first.stuck.checking, true, 'the page asks again soon')
  assert.match(first.stuck.checks[0].detail.de, /dauert gerade etwas länger/i)
  assert.equal(first.stuck.checks[0].required, false)
  const late = await eventually('the checks given up', async () => {
    const { stuck } = await list()
    return /wird erneut versucht/.test(stuck.checks[0].detail.de) && stuck
  })
  assert.equal(late.checks.length, 1)
  await eventually('trying again', () => globalThis.sticky.stuck.asked >= 3)
  await new Promise(r => setTimeout(r, 1200))
  assert.equal(globalThis.sticky.stuck.open, 3, 'never more than three at a time')
  // From now on nothing is tried any more, also not when the user asks for it, and the page says what helps instead.
  const last = await eventually('the third given up', async () => {
    const { stuck } = await list()
    return !stuck.checking && stuck
  })
  assert.match(last.checks[0].detail.de, /Starte Void Code neu/)
  assert.match(last.checks[0].detail.en, /Restart Void Code/)
  assert.doesNotMatch(last.checks[0].detail.de, /erneut versucht/)
  await host.handle('POST', '/v1/extensions/stuck/check')
  await new Promise(r => setTimeout(r, 300))
  assert.equal(globalThis.sticky.stuck.asked, 3)
  assert.equal((await host.handle('POST', '/v1/extensions/stuck/enabled', { enabled: true }))[0], 409)
})

test('after three checks that hung, one that ends brings the result or makes room for a new try', async t => {
  const { host, list } = several(t, { demo: STICKY('demo') }, { limits: { answer: 50, checks: 100, retry: 10 } })
  await host.load()
  const mine = globalThis.sticky.demo
  const wait = []
  Object.defineProperty(mine, 'gate', { get: () => (wait.length < 4 ? wait[wait.push(gate()) - 1] : null) })
  const says = async pattern => pattern.test((await list()).demo.checks[0].detail?.de ?? '')
  await eventually('three that hang', () => says(/Starte Void Code neu/))
  assert.equal(mine.asked, 3)
  // The newest one ends: its result is the one that is shown.
  wait[2].open()
  await eventually('the result', async () => (await list()).demo.ready)
  // Two older ones still hang. The next one does too, which makes three; then an older one ends and says nothing new.
  await host.handle('POST', '/v1/extensions/demo/check')
  await eventually('three again', async () => /Starte Void Code neu/.test((await list()).demo.checks.at(-1).detail?.de ?? ''))
  assert.equal(mine.asked, 4)
  wait[0].open()
  await eventually('a new try', async () => mine.asked === 5 && (await list()).demo.checks.length === 1)
})

test('checks that end late still count, and one that is switched on stays "ready" while its first checks are slow', async t => {
  const { host, list } = several(t, { slow: STICKY('slow') }, { state: { slow: { enabled: true } }, limits: { answer: 50, checks: 150 } })
  await host.load()
  const wait = (globalThis.sticky.slow.gate = gate())
  assert.equal((await list()).slow.ready, true, 'still checking')
  await eventually('the checks given up', async () => /zu lange/.test((await list()).slow.checks[0].detail?.de ?? ''))
  assert.equal((await list()).slow.ready, true, 'given up for now')
  wait.open()
  const after = await eventually('the late result', async () => {
    const { slow } = await list()
    return slow.checks[0].id === 'tool' && slow
  })
  assert.deepEqual([after.ready, after.checks.length, globalThis.sticky.slow.asked], [true, 1, 1])
})

test('what was known stays while newer checks hang, switching on does not wait for them, and a long step is never cut off', async t => {
  const { host, list } = several(t, { demo: STICKY('demo') }, { checksFreshMs: 0, limits: { answer: 60, checks: 120, retry: 60_000 } })
  await host.load()
  assert.equal((await list()).demo.ready, true)
  globalThis.sticky.demo.gate = never()
  const [status] = await host.handle('POST', '/v1/extensions/demo/enabled', { enabled: true })
  assert.equal(status, 200)
  const late = await eventually('the checks given up', async () => {
    const { demo } = await list()
    return demo.checks.length === 2 && demo
  })
  assert.deepEqual([late.ready, late.checks[0].state, late.checks[1].id], [true, 'ok', 'host'])
  // The step takes longer than any limit of the checks.
  const started = Date.now()
  await host.handle('POST', '/v1/extensions/demo/actions/long')
  const done = await eventually('the step', async () => {
    const { demo } = await list()
    return demo.operation?.phase !== 'running' && demo
  })
  assert.equal(done.operation.phase, 'done')
  assert.ok(Date.now() - started >= 290)
  // "Check again" works once the reason is gone.
  globalThis.sticky.demo.gate = null
  await host.handle('POST', '/v1/extensions/demo/check')
  const again = (await list()).demo
  assert.deepEqual([again.ready, again.checks.length], [true, 1])
})

test('a program that did not answer in time is not reported as missing at once; after two more tries it is', async t => {
  const { host, list } = several(t, {
    demo: `
globalThis.doubt = 0
export default {
  async checks(ctx) {
    globalThis.doubt++
    const r = await ctx.run(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { timeoutMs: 100 })
    return [{ id: 'tool', required: true, state: r.code === 0 ? 'ok' : 'missing', title: { en: 'Tool' } }]
  },
}`,
  }, { state: { demo: { enabled: true } }, limits: { answer: 30_000, checks: 30_000, retry: 10 } })
  await host.load()
  const first = (await list()).demo
  assert.equal(first.ready, true)
  assert.equal(first.checks[0].id, 'host')
  const last = await eventually('the result', async () => {
    const { demo } = await list()
    return demo.checks[0].id === 'tool' && demo
  }, 40_000)
  assert.deepEqual([last.ready, last.checks[0].state, globalThis.doubt], [false, 'missing', 3])
})

test('an extension whose start hangs holds up neither the others nor "New in Void Code"', async t => {
  const { host, list } = several(t, { stuck: `export default { start: () => new Promise(() => {}) , async checks() { return [] } }`, fine: FINE }, { limits: { start: 100, answer: 5_000 } })
  const loading = host.load()
  assert.equal(await host.isNewToUser('fine'), true)
  await loading
  const all = await list()
  assert.deepEqual([all.fine.ready, all.stuck.loadError], [true, null])
})

test('a switch turned while its extension still starts reaches it, and one that hangs over a change still gets its answer', async t => {
  const { host, stateFile } = several(t, {
    demo: `
globalThis.told = []
export default {
  start: () => new Promise(r => setTimeout(r, 200)),
  async checks() { return [] },
  options: [{ id: 'quiet', label: { en: 'Quiet' }, default: false }],
  onEnabledChange(ctx, on) { globalThis.told.push(on); return new Promise(() => {}) },
  onOptionChange() { throw new Error('no') },
}`,
  }, { limits: { change: 100 } })
  const loading = host.load()
  const [status, { extension }] = await host.handle('POST', '/v1/extensions/demo/enabled', { enabled: true })
  assert.deepEqual([status, extension.enabled, globalThis.told], [200, true, [true]])
  await loading
  assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).extensions.demo.enabled, true)
  assert.equal((await host.handle('POST', '/v1/extensions/demo/options', { id: 'quiet', value: true }))[0], 200)
})

test('a taken port is taken over as soon as it is free, with the switches as the other server left them', async t => {
  const { startBridge } = await import('../features/token-optimizer/bridge.mjs')
  const first = several(t, { demo: FINE })
  await first.host.load()
  const old = listen(first.host, 0)
  await new Promise(r => old.once('listening', r))
  const { port } = old.address()
  const featuresDir = path.join(path.dirname(first.stateFile), 'features')
  const second = createHost({ featuresDir, features: [{ id: 'demo', extension: 'extension.mjs', name: 'second' }], stateFile: first.stateFile })
  await second.load()
  const next = listen(second, port, { retryMs: 30 })
  let tookOver = 0
  next.on('listening', () => tookOver++)
  t.after(() => next.close())
  await new Promise(r => setTimeout(r, 200))
  assert.equal(tookOver, 0, 'quiet while the other one answers')
  assert.equal((await ask(`http://127.0.0.1:${port}/v1/extensions`)).body.extensions[0].name, 'demo')
  await ask(`http://127.0.0.1:${port}/v1/extensions/demo/enabled`, { method: 'POST', body: '{"enabled":true}' })
  old.closeAllConnections()
  await new Promise(r => old.close(r))
  await eventually('the other server', () => tookOver > 0)
  const { body } = await ask(`http://127.0.0.1:${port}/v1/extensions`)
  assert.deepEqual([body.extensions[0].name, body.extensions[0].enabled, tookOver], ['second', true, 1])

  // One that is closed while it waits does not come back.
  const waiting = listen(second, port, { retryMs: 30 })
  await new Promise(r => setTimeout(r, 60))
  waiting.close()
  next.closeAllConnections()
  await new Promise(r => next.close(r))
  await new Promise(r => setTimeout(r, 100))
  assert.equal(waiting.listening, false)

  // The bar above the composer waits in the same way.
  const blocker = createServer().listen(0, '127.0.0.1')
  await new Promise(r => blocker.once('listening', r))
  const bar = startBridge({ enabled: () => false, port: blocker.address().port, retryMs: 30 })
  t.after(() => bar.close())
  await new Promise(r => blocker.close(r))
  await eventually('the bar', () => bar.listening)
})

test('the tests of the installed app say when a service takes a request and does not answer', async t => {
  const silent = createServer(() => {}).listen(0, '127.0.0.1')
  await new Promise(r => silent.once('listening', r))
  const { port } = silent.address()
  t.after(() => silent.closeAllConnections())
  await assert.rejects(ask(`http://127.0.0.1:${port}/v1/extensions`, {}, 200), /took the request but did not answer within 0.2 s \(GET \/v1\/extensions\)/)
  silent.closeAllConnections()
  await new Promise(r => silent.close(r))
  await assert.rejects(ask(`http://127.0.0.1:${port}/`, {}, 5_000), error => !/did not answer/.test(error.message))
})

test("the host's log: short, on this computer, and without the paths a program was given", async t => {
  const { openLog, note } = await import('../extensions/log.mjs')
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'void-log-')), 'void', 'host.log')
  note('before it is open')
  fs.mkdirSync(path.dirname(file))
  fs.writeFileSync(file, `${'x'.repeat(99)}\n`.repeat(2000))
  openLog(file)
  t.after(() => openLog(path.join(file, 'nowhere')))
  assert.ok(fs.statSync(file).size < 70_000)
  const before = runtime.runTimings.noteMs
  runtime.runTimings.noteMs = 50
  t.after(() => (runtime.runTimings.noteMs = before))
  await runtime.run(process.execPath, ['-e', 'setTimeout(() => {}, 400)', '--', 'plain', path.join(os.homedir(), 'secret place')])
  const text = fs.readFileSync(file, 'utf8')
  assert.match(text, /plain \(pid \d+\): still running after/)
  assert.match(text, /plain \(pid \d+\): ended with 0 after/)
  assert.ok(!text.includes('secret place') && !text.includes('before it is open'))
})

test('a part that is still being built is started and can be switched, and no list has it', async () => {
  const { root, host } = fixture(DEMO, { features: [{ id: 'demo', extension: 'extension.mjs', name: 'Void Code', unreleased: true }] })
  await host.load()
  assert.deepEqual((await host.handle('GET', '/v1/extensions'))[1].extensions, [])
  assert.equal(await host.isNewToUser('demo'), false)
  await host.warmUp()
  assert.equal(host.entries.get('demo').checks, null)
  const state = () => JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8')).extensions.demo
  assert.equal(state().enabled, false)
  globalThis.demo.installed = true
  const [, { extension }] = await host.handle('POST', '/v1/extensions/demo/enabled', { enabled: true })
  assert.equal(extension.enabled, true)
  assert.equal(state().enabled, true)
  await host.handle('POST', '/v1/extensions/demo/enabled', { enabled: false })
})

test('a server that waited for another one tells its extensions how the switches are now', async () => {
  const source = `export default {
  start: ctx => { globalThis.takeOver = { ctx, seen: [] } },
  onTakeOver: ctx => { globalThis.takeOver.seen.push(ctx.enabled()) },
}`
  const { root, host } = fixture(source)
  await host.load()
  const other = createServer().listen(0, '127.0.0.1')
  await new Promise(r => other.once('listening', r))
  const server = listen(host, other.address().port, { retryMs: 20 })
  await new Promise(r => setTimeout(r, 60))
  // Another server on this PC answered, and there the user has turned the switch.
  fs.writeFileSync(path.join(root, 'state.json'), JSON.stringify({ version: 1, extensions: { demo: { enabled: true } } }))
  const { ctx, seen } = globalThis.takeOver
  assert.deepEqual([ctx.enabled(), ctx.enabledNow(), seen], [false, true, []])
  other.close()
  await new Promise(r => server.once('listening', r))
  for (let i = 0; i < 50 && seen.length === 0; i++) await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(seen, [true])
  await new Promise(r => server.close(r))
})

test('"platforms": Void Code on Linux lists the feature as not there, starts nothing of it and leaves its switch as it was stored', async () => {
  const LOADED = `globalThis.loaded = (globalThis.loaded ?? 0) + 1\n${DEMO}`
  const meta = { id: 'demo', extension: 'extension.mjs', name: 'Demo', description: { en: 'Demo' }, summary: { en: 'A demo' }, icon: 'send', panel: 'demo', platforms: ['win32'] }
  const stored = { version: 1, extensions: { demo: { enabled: true, used: true, options: { loud: true } } } }
  const start = async system => {
    globalThis.loaded = 0
    const { root, host } = fixture(LOADED, { features: [meta], system })
    Object.assign(host.state.extensions, structuredClone(stored.extensions))
    await host.load()
    return { root, host, loaded: globalThis.loaded }
  }
  const { root, host, loaded } = await start({ platform: 'linux', electron: '40.0.0' })
  assert.equal(loaded, 0)
  const [, { extensions: [view] }] = await host.handle('GET', '/v1/extensions')
  assert.equal(view.unsupported, true)
  assert.deepEqual([view.enabled, view.ready, view.checking, view.loadError, view.operation], [false, false, false, null, null])
  assert.deepEqual([view.checks, view.options, view.actions], [[], [], []])
  assert.deepEqual([view.name, view.summary, view.icon, view.panel], ['Demo', { en: 'A demo' }, 'send', 'demo'])
  for (const [path, body] of [['enabled', { enabled: true }], ['enabled', { enabled: false }], ['options', { id: 'loud', value: false }], ['actions/install', null], ['actions/setup', null], ['check', null]]) {
    const [status, answer] = await host.handle('POST', `/v1/extensions/demo/${path}`, body)
    assert.deepEqual([status, answer.ok, answer.error, answer.extension.unsupported], [409, false, 'not available on this system', true], path)
  }
  assert.equal(await host.isNewToUser('demo'), false)
  await host.warmUp()
  await host.takeOver()
  assert.deepEqual(host.state.extensions, stored.extensions)
  assert.equal(fs.existsSync(path.join(root, 'state.json')), false)
  assert.equal(globalThis.loaded, 0)
  // The same on Windows, and in the server of Void Code on Windows that runs in the WSL (Linux without Electron).
  for (const system of [{ platform: 'win32', electron: '40.0.0' }, { platform: 'linux', electron: undefined }]) {
    const other = await start(system)
    const [, { extensions: [there] }] = await other.host.handle('GET', '/v1/extensions')
    assert.equal('unsupported' in there, false)
    assert.equal(there.enabled, true)
    assert.equal(there.checks.length, 2)
  }
  // A feature that names no system is there everywhere.
  const everywhere = fixture(DEMO, { system: { platform: 'linux', electron: '40.0.0' } })
  await everywhere.host.load()
  assert.equal('unsupported' in (await everywhere.host.handle('GET', '/v1/extensions/demo'))[1].extension, false)
})

test('on Linux Computer Use, Telegram Remote and Cloud Sync are not there yet, Token Optimizer is', () => {
  const dir = path.join(import.meta.dirname, '..', 'features')
  const on = (id, system) => isSupported(JSON.parse(fs.readFileSync(path.join(dir, id, 'feature.json'), 'utf8')), system)
  const ids = fs.readdirSync(dir).filter(id => fs.existsSync(path.join(dir, id, 'feature.json')))
  assert.deepEqual(ids.filter(id => !on(id, { platform: 'linux', electron: '40.0.0' })), ['cloud-sync', 'computer-use', 'telegram'])
  for (const system of [{ platform: 'win32', electron: '40.0.0' }, { platform: 'linux', electron: undefined }]) assert.deepEqual(ids.filter(id => !on(id, system)), [])
})
