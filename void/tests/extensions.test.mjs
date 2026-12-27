// The extension host (void/extensions/host.mjs): switch, checks, setup steps, local service.
//   node --test void/tests/extensions.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHost, listen, allowedOrigin } from '../extensions/host.mjs'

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
