// A test copy of Void Code next to the user's own: its services get their own ports (VOID_PORT_BASE), its window
// learns them and cannot reach the standard ones. void/extensions/ports.mjs, void/desktop/ports.cjs.
//   node --test void/tests/ports.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { portBase, servicePort, DEFAULT_BASE } from '../extensions/ports.mjs'

const HERE = import.meta.dirname
const require = createRequire(import.meta.url)

test('a normal start uses the standard ports', () => {
  assert.equal(portBase({}), DEFAULT_BASE)
  assert.equal(servicePort('extensions', {}), 24860)
  assert.equal(servicePort('bar', { VOID_PORT_BASE: '' }), 24861)
  assert.equal(servicePort('computerUse', {}), 24862)
  assert.equal(servicePort('telegram', {}), 24863)
})

test('a test copy uses its own block', () => {
  const env = { VOID_PORT_BASE: '34860' }
  assert.deepEqual([servicePort('extensions', env), servicePort('bar', env), servicePort('computerUse', env), servicePort('telegram', env)], [34860, 34861, 34862, 34863])
})

test('a block that is not usable stops the services instead of falling back to the standard ones', () => {
  for (const raw of ['abc', '80', '70000', '34860.5', String(DEFAULT_BASE)]) {
    assert.throws(() => portBase({ VOID_PORT_BASE: raw }), /VOID_PORT_BASE/, raw)
  }
  assert.throws(() => servicePort('dashboard', {}), /unknown/)
})

test('the server parts listen on the block of VOID_PORT_BASE', () => {
  const ask = env =>
    execFileSync(process.execPath, ['--input-type=module', '-e', `
      const host = await import(${JSON.stringify(new URL('../extensions/host.mjs', import.meta.url).href)})
      const cu = await import(${JSON.stringify(new URL('../features/computer-use/service.mjs', import.meta.url).href)})
      console.log(JSON.stringify([host.PORT, cu.PORT]))`], { env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  assert.deepEqual(JSON.parse(ask({ VOID_PORT_BASE: '' })), [24860, 24862])
  assert.deepEqual(JSON.parse(ask({ VOID_PORT_BASE: '41230' })), [41230, 41232])
  assert.throws(() => ask({ VOID_PORT_BASE: 'nope' }), 'an unusable block does not start on the standard ports')
})

test('the bar asks its window for the port and keeps 24861 on a normal start', () => {
  const bar = fs.readFileSync(path.join(HERE, '..', 'features', 'token-optimizer', 'bar.js'), 'utf8')
  const line = /const BASE = (.+)\n/.exec(bar)[1]
  const evaluate = window => new Function('window', `return ${line}`)(window)
  assert.equal(evaluate({}), 'http://127.0.0.1:24861')
  assert.equal(evaluate({ voidPorts: { bar: 34861 } }), 'http://127.0.0.1:34861')
})

/** Loads void/desktop/ports.cjs fresh with a recording stand-in for 'electron'. */
function loadDesktop(env) {
  const calls = { ipc: [], whenReady: 0, blocked: null, preload: null, claimed: [] }
  let ready = null
  const claim = protocol => (calls.claimed.push(protocol), true)
  const electron = {
    app: { whenReady: () => (calls.whenReady++, { then: fn => (ready = fn) }), setAsDefaultProtocolClient: claim },
    ipcMain: { on: (channel, fn) => calls.ipc.push([channel, fn]) },
    session: {
      defaultSession: {
        webRequest: { onBeforeRequest: (filter, fn) => (calls.blocked = { filter, fn }) },
        registerPreloadScript: options => (calls.preload = options),
      },
    },
  }
  const Module = require('node:module')
  const original = Module._load
  const file = path.join(HERE, '..', 'desktop', 'ports.cjs')
  const saved = process.env.VOID_PORT_BASE
  Module._load = function (request, ...rest) {
    return request === 'electron' ? electron : original.call(this, request, ...rest)
  }
  try {
    if (env === undefined) delete process.env.VOID_PORT_BASE
    else process.env.VOID_PORT_BASE = env
    delete require.cache[require.resolve(file)]
    require(file)
  } finally {
    Module._load = original
    if (saved === undefined) delete process.env.VOID_PORT_BASE
    else process.env.VOID_PORT_BASE = saved
  }
  ready?.()
  calls.app = electron.app
  calls.original = { claim }
  return calls
}

test('desktop: a normal start changes nothing in the window', () => {
  const calls = loadDesktop(undefined)
  assert.equal(calls.whenReady, 0)
  assert.equal(calls.ipc.length, 0)
  assert.equal(calls.blocked, null)
  assert.equal(calls.preload, null)
  assert.equal(calls.app.setAsDefaultProtocolClient, calls.original.claim, 't3code:// links still go to this app')
})

test("desktop: a test copy leaves the t3code:// link with the user's app", () => {
  const calls = loadDesktop('34860')
  const log = console.log
  console.log = () => {}
  try {
    assert.equal(calls.app.setAsDefaultProtocolClient('t3code'), false)
  } finally {
    console.log = log
  }
  assert.deepEqual(calls.claimed, [])
})

test("desktop: a test copy hands its block to the window and blocks the user's app", () => {
  const calls = loadDesktop('34860')
  const [[channel, answer]] = calls.ipc
  assert.equal(channel, 'void:ports')
  const event = {}
  answer(event)
  assert.deepEqual(event.returnValue, { base: 34860, extensions: 34860, bar: 34861, computerUse: 34862, telegram: 34863 })
  // In the app the preload lies next to it (apply-dist copies both).
  assert.equal(path.basename(calls.preload.filePath), 'void-ports-preload.cjs')
  assert.equal(calls.preload.type, 'frame')
  for (const port of [24860, 24861, 24862, 24863]) {
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) assert.ok(calls.blocked.filter.urls.includes(`http://${host}:${port}/*`), `${host}:${port}`)
  }
  let result = null
  const log = console.error
  console.error = () => {}
  try {
    calls.blocked.fn({ method: 'POST', url: 'http://127.0.0.1:24860/v1/extensions/token-optimizer/enabled' }, r => (result = r))
  } finally {
    console.error = log
  }
  assert.deepEqual(result, { cancel: true })
})

test('desktop: an unusable block still blocks the standard ports and hands out nothing', () => {
  const calls = loadDesktop('24860')
  const event = {}
  calls.ipc[0][1](event)
  assert.equal(event.returnValue, null)
  assert.equal(calls.preload, null)
  assert.ok(calls.blocked.filter.urls.includes('http://127.0.0.1:24861/*'))
})

test('desktop: the preload hands the block to the page only when there is one', () => {
  const file = path.join(HERE, '..', 'desktop', 'ports-preload.cjs')
  const Module = require('node:module')
  const original = Module._load
  const run = answer => {
    const exposed = []
    Module._load = function (request, ...rest) {
      return request === 'electron'
        ? { contextBridge: { exposeInMainWorld: (key, value) => exposed.push([key, value]) }, ipcRenderer: { sendSync: () => answer } }
        : original.call(this, request, ...rest)
    }
    try {
      delete require.cache[require.resolve(file)]
      require(file)
    } finally {
      Module._load = original
    }
    return exposed
  }
  assert.deepEqual(run({ base: 34860, bar: 34861 }), [['voidPorts', { base: 34860, bar: 34861 }]])
  assert.deepEqual(run(null), [])
})

test("the build copies the desktop module and loads it before the app's own main, without a try", () => {
  const source = fs.readFileSync(path.join(HERE, '..', 'apply-dist.mjs'), 'utf8')
  assert.match(source, /'desktop', 'ports\.cjs'\), path\.join\(electronDir, 'void-ports\.cjs'\)/)
  assert.match(source, /'desktop', 'ports-preload\.cjs'\), path\.join\(electronDir, 'void-ports-preload\.cjs'\)/)
  assert.ok(source.includes('`// ${MARK}\\n${ports}\\n${m}\\n${requires.join'), "before the app's own main")
})
