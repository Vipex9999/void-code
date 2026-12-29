// Cloud Sync's service: the real one with the real engine, on free ports, each PC with the server of
// fixtures/cloud-sync/fake-server.mjs behind it. What a user does goes over HTTP like the window sends it.
// Nothing here is a real cloud, key or chat.
import { root, voidHome } from './lib/isolate.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { cloudAllowed, createCloudSyncService } from '../features/cloud-sync/service.mjs'
import { createHost } from '../extensions/host.mjs'
import { openLog } from '../extensions/log.mjs'
import { findCloudFolders } from '../features/cloud-sync/lib/cloud-folders.mjs'
import { openAccess } from '../features/cloud-sync/lib/engine.mjs'
import { cloudError } from '../features/cloud-sync/lib/remote.mjs'
import { createSecrets } from '../features/cloud-sync/lib/secrets.mjs'
import { openState } from '../features/cloud-sync/lib/state.mjs'
import { createServer } from './fixtures/cloud-sync/fake-server.mjs'
import { startFakeWebdav } from './fixtures/cloud-sync/fake-webdav.mjs'

const PASSWORD = 'eine lange Passphrase'
const store = { name: 'test', protect: async plain => Buffer.from(plain).reverse(), unprotect: async sealed => Buffer.from(sealed).reverse() }
const LOG = path.join(root, 'host.log')
openLog(LOG)
const services = [], fakes = []
after(async () => {
  for (const service of services) await service.close()
  for (const fake of fakes) await fake.close()
})

/** `check` until it is true, for whatever the service does by itself. */
async function until(check, what = String(check)) {
  for (const end = Date.now() + 20_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 10))) {
    const found = await check()
    if (found) return found
  }
  assert.fail(`did not happen: ${what}`)
}
const freePort = async () => {
  const probe = http.createServer().listen(0, '127.0.0.1')
  await new Promise(resolve => probe.once('listening', resolve))
  const { port } = probe.address()
  await new Promise(resolve => probe.close(resolve))
  return port
}

let worlds = 0
const world = () => {
  const base = path.join(root, `service-${++worlds}`)
  fs.mkdirSync(path.join(base, 'cloud'), { recursive: true })
  return base
}
/** The server of a PC: the bridge as the real one has it, with the moment it is ready and the one it ends. */
function pcOf(base, name) {
  const server = createServer({ root: base, name })
  server.addScratch()
  server.addProject('project-1', 'App')
  const life = { bridge: null, ready: null, end: null }
  life.start = ({ ready = true } = {}) => {
    const opened = Promise.withResolvers(), closing = new AbortController()
    if (ready) opened.resolve()
    life.ready = opened.resolve
    const bridge = life.bridge = { ...server.bridge, host: async () => server.host, ready: opened.promise, closing: closing.signal }
    life.end = () => {
      closing.abort()
      if (life.bridge === bridge) life.bridge = null
    }
  }
  return Object.assign(server, { life, dir: path.join(base, name, 'data') })
}
/** Another Void Code on that PC. `on`: the switch. */
function start(pc, { on = true, port = 0, ...more } = {}) {
  const app = { on, seen: [] }
  const service = createCloudSyncService({
    dataDir: pc.dir, enabled: () => app.on,
    deps: {
      port, env: {}, bridge: () => pc.life.bridge, retryMs: 20, lookMs: 10, ...more,
      engine: { secrets: createSecrets({ dir: pc.dir, platform: 'test', store }), patience: { pause: 1 }, onEvent: event => app.onEvent?.(event), ...more.engine },
    },
  })
  services.push(service)
  const send = async (method, name, body, headers = {}) => {
    const response = await fetch(`http://127.0.0.1:${service.address().port}/v1/cloud-sync/${name}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const text = await response.text()
    app.seen.push(text)
    return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null }
  }
  const good = async answer => {
    const { status, body } = await answer
    assert.deepEqual([status, body.ok], [200, true], JSON.stringify(body))
    return body
  }
  return Object.assign(app, {
    service, send,
    get: (name, language = 'de') => good(send('GET', `${name}?language=${language}`)),
    post: (name, body = {}) => good(send('POST', name, body)),
    refused: async (name, body = {}) => {
      const { status, body: { ok, error, text } } = await send('POST', name, body)
      assert.equal(ok, false)
      return [status, error, typeof text]
    },
    /** Switches it on or off, or lets it start. */
    async turn(on = app.on) {
      app.on = on
      await service.settle()
    },
    listening: () => until(() => service.address(), 'it has the port'),
    async ready() {
      await app.listening()
      return until(async () => (await app.get('state')).state === 'ready', 'the engine is there')
    },
    /** Runs to its end like the page does it: ask how it stands until nothing runs. */
    async run(kind, options) {
      const before = (await app.get('state')).report?.endedAt
      await app.post('run', { kind, ...options })
      const { report } = await until(async () => {
        const now = await app.get('state')
        return !now.running && now.report?.endedAt !== before && now
      }, `${kind} ends`)
      assert.equal(report.end, 'done', report.headline)
      return (await app.get('report')).report
    },
    async preview(kind) {
      await app.post('preview', { kind })
      return until(async () => {
        const { preview } = await app.get('preview')
        return preview?.at && preview
      }, 'the preview')
    },
  })
}
const join = (base, more) => ({ access: { kind: 'folder', folder: path.join(base, 'cloud') }, password: PASSWORD, ...more })

test('the way of a user: connect, save, fetch on the second PC, a conflict, the report, disconnect', async () => {
  const base = world()
  const [laptop, home] = [pcOf(base, 'Laptop'), pcOf(base, 'Heim-PC')]
  laptop.life.start()
  home.life.start()
  const a = start(laptop), b = start(home)
  await Promise.all([a.turn(), b.turn()])
  await Promise.all([a.ready(), b.ready()])

  const first = await a.get('state')
  assert.deepEqual([first.connected, first.running, first.unfinished, first.report, first.login], [false, null, null, null, null])
  assert.deepEqual(await a.refused('run', { kind: 'save' }), [409, 'not_connected', 'string'])
  assert.deepEqual(await a.refused('connect', { ...join(base), password: 'zu kurz' }), [409, 'weak_password', 'string'])
  // Whether to ask for a new password or for the one of the other PC.
  const { access } = join(base)
  assert.deepEqual(await a.post('look', { access }), { ok: true, vault: false, known: false, changed: false, twins: [] })
  assert.deepEqual(fs.readdirSync(access.folder), [])
  assert.equal((await a.post('connect', join(base, { deviceName: 'Laptop' }))).created, true)
  assert.deepEqual(await b.post('look', { access }), { ok: true, vault: true, known: false, changed: false, twins: [] })
  assert.equal((await b.get('state')).connected, false)
  assert.deepEqual(await b.refused('look', { access: { kind: 'folder', folder: path.join(base, 'nowhere') } }), [409, 'offline', 'string'])
  const { connected, cloud, device } = await a.get('state')
  assert.deepEqual([connected, cloud, device], [true, { kind: 'folder' }, { name: 'Laptop' }])

  laptop.say('thread:1', 'Anfang')
  laptop.rename('thread:1', 'Plan')
  laptop.say('thread:2', 'Etwas anderes')
  const shown = await a.preview('save')
  assert.deepEqual(shown.threads.map(({ title, state }) => [title, state]).sort(), [['Plan', 'new'], ['thread:2', 'new']])
  assert.ok(shown.bytes > 0)
  await a.run('save')
  assert.equal((await a.get('state')).report.headline, '2 Threads gesichert.')
  assert.equal((await a.get('state')).report.waits, false)
  assert.equal((await a.get('state', 'en')).report.headline, '2 threads saved.')

  assert.deepEqual(await b.refused('connect', { ...join(base), password: 'ein falsches Passwort' }), [409, 'wrong_password', 'string'])
  assert.equal((await b.post('connect', join(base, { deviceName: 'Heim-PC' }))).created, false)
  // Which project goes where, and only what the user wants.
  await b.preview('fetch')
  const { projects, withoutProject } = await b.get('projects')
  assert.deepEqual(projects.map(({ id, title, here, selected, chosen, suggestions }) => [id, title, here, selected, chosen, suggestions[0].kind]), [['project-1', 'App', true, true, null, 'same_id']])
  assert.equal(withoutProject.selected, true)
  await b.post('selection', { projects: [null] })
  assert.equal((await b.get('projects')).projects[0].selected, false)
  await b.run('fetch')
  assert.deepEqual(home.titles(), {})
  await b.post('selection', { all: true })
  await b.post('project', { id: 'project-1', folder: home.projects.get('project-1').folder, projectId: 'project-1' })
  assert.deepEqual((await b.preview('fetch')).threads.map(({ title, from }) => [title, from]).sort(), [['Plan', 'Laptop'], ['thread:2', 'Laptop']])
  await b.run('fetch', { threads: ['thread:1'] })
  assert.deepEqual(home.titles(), { Plan: ['Anfang'] })
  await b.run('sync')
  assert.deepEqual(home.titles(), laptop.titles())

  laptop.say('thread:1', 'am Laptop')
  home.say('thread:1', 'daheim')
  await a.run('sync')
  await b.run('sync')
  await a.run('sync')
  await b.run('sync')
  assert.deepEqual(laptop.titles(), home.titles())
  const copy = Object.keys(home.titles()).find(title => title.startsWith('Plan ('))
  assert.match(copy, /^Plan \(vom (Laptop|Heim-PC), .+\)$/)
  await a.run('sync')
  assert.deepEqual((await a.get('report')).report.headline, 'Alles ist schon auf dem neuesten Stand.')

  assert.deepEqual(await a.post('disconnect'), { ok: true, passwordRemoved: null, accessRemoved: true })
  assert.equal((await a.get('state')).connected, false)
  assert.equal(fs.existsSync(path.join(laptop.dir, 'secrets.json')), false)
  assert.ok(Object.keys(laptop.titles()).length === 3, 'the threads stay')

  // What went in stayed in.
  const said = [...a.seen, ...b.seen, fs.readFileSync(LOG, 'utf8')].join('\n')
  for (const secret of [PASSWORD, 'zu kurz', 'ein falsches Passwort', JSON.stringify(path.join(base, 'cloud')).slice(1, -1), path.join(base, 'cloud')]) assert.ok(!said.includes(secret), secret)
  assert.doesNotMatch(fs.readFileSync(LOG, 'utf8'), /Plan|thread:/)
})

test('switched off there is no port, no file and nobody who asks the server for anything', async () => {
  const pc = pcOf(world(), 'Laptop')
  pc.life.start()
  pc.say('thread:1', 'Hallo')
  let asked = 0
  const app = start(pc, { on: false, bridge: () => { asked++; return pc.life.bridge } })
  await app.turn()
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.deepEqual([app.service.address() ?? null, app.service.status(), asked, fs.existsSync(pc.dir), pc.calls], [null, null, 0, false, []])

  await app.turn(true)
  await app.ready()
  const { port } = app.service.address()
  // Without a cloud it only waits.
  assert.deepEqual(pc.calls, [])
  await app.turn(false)
  assert.equal(app.service.status(), null)
  await assert.rejects(fetch(`http://127.0.0.1:${port}/v1/cloud-sync/state`))
  const before = asked
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(asked, before)
  // The notes are closed: Windows would not let go of an open file.
  fs.rmSync(pc.dir, { recursive: true })
  await app.turn(true)
  await app.ready()
})

test('only the window of Void Code and this PC get an answer', async () => {
  const pc = pcOf(world(), 'Laptop')
  pc.life.start()
  const app = start(pc)
  await app.turn()
  await app.ready()
  const own = await app.send('GET', 'state', undefined, { Origin: 't3code://app' })
  assert.deepEqual([own.status, own.headers.get('access-control-allow-origin'), own.headers.get('cache-control')], [200, 't3code://app', 'no-store'])
  const { port } = app.service.address()
  const raw = (method, at, headers) => new Promise((resolve, reject) => http.request({ host: '127.0.0.1', port, method, path: at, headers }, response => {
    response.resume()
    resolve(response.statusCode)
  }).on('error', reject).end())
  const at = '/v1/cloud-sync/state'
  // Also not a page an agent runs on this PC: whoever gets in here can point the threads at a cloud of his own.
  for (const origin of ['https://evil.example', 'http://localhost:5173', 'http://127.0.0.1:5173', 'null']) {
    assert.equal(await raw('GET', at, { Origin: origin }), 403, origin)
    assert.equal(await raw('POST', '/v1/cloud-sync/disconnect', { Origin: origin }), 403, origin)
    assert.equal(await raw('OPTIONS', at, { Origin: origin }), 403, origin)
  }
  assert.equal(await raw('GET', at, { Host: `evil.example:${port}` }), 403)
  // A page that opens the address, or has it as an image or a frame, sends no Origin.
  for (const headers of [{ 'Sec-Fetch-Mode': 'no-cors' }, { 'Sec-Fetch-Mode': 'navigate' }, { 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Site': 'same-origin' }]) assert.equal(await raw('GET', at, headers), 403, JSON.stringify(headers))
  assert.equal(await raw('GET', at, { 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Site': 'cross-site' }), 200)
  assert.equal(await raw('OPTIONS', at, { Origin: 't3code://app' }), 204)
  assert.equal(await raw('GET', '/'), 404)
  assert.equal(await raw('GET', '/v1/cloud-sync/toString'), 404)
  assert.equal(await raw('GET', '/v1/cloud-sync/disconnect'), 405)
  const bad = await fetch(`http://127.0.0.1:${port}/v1/cloud-sync/run`, { method: 'POST', body: '{ half' })
  assert.deepEqual([bad.status, (await bad.json()).error], [400, 'invalid'])
  for (const [name, body] of [['run', { kind: 'close' }], ['run', { kind: 'save', threads: [] }], ['selection', { projects: 'all' }], ['project', { id: 'a', folder: 'relative' }], ['preview', {}],
    ['connect', { password: PASSWORD, access: { kind: 'folder', folder: 'relative' } }], ['connect', { password: PASSWORD, access: { kind: 'webdav', address: 'http://127.0.0.1' } }], ['connect', { access: { kind: 'folder', folder: root } }]]) {
    assert.deepEqual(await app.refused(name, body), [400, 'invalid', 'string'], JSON.stringify([name, body]))
  }
  await assert.rejects(fetch(`http://127.0.0.1:${port}/v1/cloud-sync/run`, { method: 'POST', body: 'x'.repeat(3 * 1024 * 1024) }))
  assert.equal((await app.get('state')).state, 'ready')
})

test('a run waits for the server, stops with it and goes on after the restart, and only once', async () => {
  const base = world(), port = await freePort()
  const pc = pcOf(base, 'Laptop')
  for (let n = 1; n <= 6; n++) pc.say(`thread:${n}`, 'Hallo')
  const app = start(pc, { port })
  await app.turn()
  await app.listening()
  // The switch is on, but there is no server yet, and then one that takes no commands yet.
  assert.equal((await app.get('state')).state, 'waiting')
  assert.deepEqual(await app.refused('run', { kind: 'save' }), [503, 'not_ready', 'string'])
  pc.life.start({ ready: false })
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal((await app.get('state')).state, 'waiting')
  assert.deepEqual(pc.calls, [])
  pc.life.ready()
  await app.ready()
  await app.post('connect', join(base, { deviceName: 'Laptop' }))

  // The next Void Code (an update, or a second one) is there already and waits for its turn.
  const next = start(pc, { port })
  await next.turn()
  assert.equal(next.service.address(), null)
  assert.equal(next.service.status().state, 'waiting')

  let ended = false
  app.onEvent = event => { if (event.phase === 'save' && event.done === 2 && !ended) { ended = true; pc.life.end() } }
  await app.post('run', { kind: 'save' })
  await until(async () => ended && (await app.get('state')).state === 'waiting', 'the server is gone')
  const saved = () => pc.calls.filter(([what]) => what === 'export').length
  const before = saved()
  assert.ok(before >= 2 && before < 12, `${before}`)

  // While the old one has the port nobody goes on, not even with a new server there.
  await app.turn(false)
  await next.listening()
  assert.equal(saved(), before)
  const begun = []
  next.onEvent = event => { if (event.type === 'end') begun.push(event.report.kind) }
  pc.life.start()
  const { report } = await until(async () => {
    const now = await next.get('state')
    return now.report?.end === 'done' && !now.running && now
  }, 'the run goes on')
  assert.equal(report.kind, 'save')
  assert.deepEqual(begun, ['save'])
  assert.equal((await next.get('state')).unfinished, null)
  assert.equal((await next.preview('save')).threads.filter(({ state }) => state === 'saved').length, 6)
})

test('a Void Code that waited for the port asks for the switch again', async () => {
  const base = world(), port = await freePort()
  const pc = pcOf(base, 'Laptop')
  pc.life.start()
  const app = start(pc, { port }), next = start(pc, { port })
  await app.turn()
  await app.ready()
  await next.turn()
  // The user switches it off in the window, which the first one answers.
  next.on = false
  await app.turn(false)
  await until(() => next.service.status() === null, 'the other one stays away as well')
  await assert.rejects(fetch(`http://127.0.0.1:${port}/v1/cloud-sync/state`))
})

test('a run can be paused, goes on, is cancelled; one that was paused waits for the user after a restart', async () => {
  const base = world()
  const pc = pcOf(base, 'Laptop')
  pc.life.start()
  for (let n = 1; n <= 4; n++) pc.say(`thread:${n}`, 'Hallo')
  let app = start(pc)
  await app.turn()
  await app.ready()
  await app.post('connect', join(base, { deviceName: 'Laptop' }))
  const pauseAt = done => new Promise(resolve => {
    app.onEvent = event => {
      if (event.phase !== 'save' || event.done !== done) return
      app.onEvent = null
      resolve(app.post('pause'))
    }
  })
  let paused = pauseAt(1)
  await app.post('run', { kind: 'save' })
  await paused
  const { running } = await app.get('state')
  assert.deepEqual([running.kind, running.phase, running.paused, running.total], ['save', 'save', true, 4])
  assert.deepEqual(await app.refused('run', { kind: 'fetch' }), [409, 'running', 'string'])
  assert.deepEqual(await app.refused('connect', join(base)), [409, 'running', 'string'])

  await app.turn(false)
  app = start(pc)
  await app.turn()
  await app.ready()
  assert.deepEqual((await app.get('state')).unfinished, { kind: 'save', paused: true, failed: null })
  paused = pauseAt(1)
  await app.post('resume')
  await paused
  await app.post('cancel')
  const { report, unfinished } = await until(async () => {
    const now = await app.get('state')
    return !now.running && now
  })
  assert.deepEqual([report.end, unfinished], ['cancelled', null])
  await app.run('save')
  assert.equal((await app.preview('save')).threads.filter(({ state }) => state === 'saved').length, 4)
})

test('a window that keeps its connection open does not hold up the end of Void Code', async () => {
  const script = `import { createCloudSyncService } from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, '../features/cloud-sync/service.mjs')).href)}
    const service = createCloudSyncService({ dataDir: ${JSON.stringify(path.join(world(), 'data'))}, enabled: () => true, deps: { port: 0, env: {}, bridge: () => undefined } })
    await service.settle()
    for (; !service.address(); ) await new Promise(resolve => setTimeout(resolve, 10))
    console.log(service.address().port)
    await new Promise(resolve => process.stdin.once('data', resolve))
    process.stdin.destroy()`
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['pipe', 'pipe', 'ignore'] })
  const gone = new Promise(resolve => child.once('exit', resolve))
  const port = Number(await new Promise(resolve => child.stdout.once('data', resolve)))
  const socket = net.connect(port, '127.0.0.1').on('error', () => {})
  // Half a request: Node itself would wait a minute for the rest.
  await new Promise(resolve => socket.write('GET /v1/cloud-sync/st', resolve))
  await new Promise(resolve => setTimeout(resolve, 100))
  child.stdin.write('end')
  const late = setTimeout(() => child.kill(), 20_000)
  assert.equal(await gone, 0, 'it ends by itself')
  clearTimeout(late)
  socket.destroy()
})

test('a run that ends Void Code each time is not begun for ever', async () => {
  const base = world()
  const pc = pcOf(base, 'Laptop')
  pc.life.start()
  pc.say('thread:1', 'Hallo')
  const app = start(pc)
  await app.turn()
  await app.ready()
  await app.post('connect', join(base, { deviceName: 'Laptop' }))
  await app.turn(false)
  // Nothing of a crash is left but the notes: they say a run was begun, by hand and then after each start.
  const cutOff = tries => {
    const state = openState(pc.dir)
    state.begin('run', { kind: 'save', threads: null, ...tries })
    state.close()
  }
  const begun = async () => {
    const next = start(pc)
    const kinds = []
    next.onEvent = event => { if (event.type === 'end') kinds.push(event.report.kind) }
    await next.turn()
    await next.ready()
    await new Promise(resolve => setTimeout(resolve, 30))
    await until(async () => !(await next.get('state')).running)
    return { next, kinds }
  }
  cutOff({ tries: 2 })
  let { next, kinds } = await begun()
  assert.deepEqual(kinds, ['save'])
  await next.turn(false)
  cutOff({ tries: 3 });
  ({ next, kinds } = await begun())
  assert.deepEqual([kinds, (await next.get('state')).unfinished], [[], { kind: 'save', paused: false, failed: null }])
  await next.post('resume')
  await until(async () => (await next.get('state')).unfinished === null && !(await next.get('state')).running)
  assert.deepEqual(kinds, ['save'])
})

test('a run without a connection says so, goes on after a restart, and one the cloud refuses waits for the user', async () => {
  const base = world()
  const fake = await startFakeWebdav()
  fakes.push(fake)
  const pc = pcOf(base, 'Laptop')
  pc.life.start()
  pc.say('thread:1', 'Hallo')
  let app = start(pc)
  await app.turn()
  await app.ready()
  const access = { kind: 'webdav', address: fake.address, name: fake.user, password: fake.password }
  assert.deepEqual(await app.refused('connect', { access, password: PASSWORD }), [409, 'insecure_local', 'string'])
  await app.post('connect', { access: { ...access, localHttp: true }, password: PASSWORD, deviceName: 'Laptop' })
  const end = async status => {
    fake.inject(() => true, { status }, 1000)
    await app.post('run', { kind: 'save' })
    const { report } = await until(async () => {
      const now = await app.get('state')
      return !now.running && now.unfinished?.failed && now
    }, 'it fails')
    fake.inject(() => false, {})
    return report.error.code
  }
  const reborn = async () => {
    await app.turn(false)
    app = start(pc)
    await app.turn()
    await app.ready()
  }
  assert.equal(await end(401), 'denied')
  await reborn()
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual((await app.get('state')).unfinished, { kind: 'save', paused: false, failed: 'denied' })
  await app.post('cancel')
  assert.equal((await app.get('state')).unfinished, null)
  const said = [...app.seen, fs.readFileSync(LOG, 'utf8')].join('\n')
  assert.ok(!said.includes(fake.password) && !said.includes(fake.address))
})

test('a run that lost the connection goes on by itself after the next start', async () => {
  const base = world()
  const pc = pcOf(base, 'Laptop')
  pc.life.start()
  pc.say('thread:1', 'Hallo')
  let online = true
  const engine = { openRemote: (access, signal) => online ? openAccess(access, signal) : (() => { throw cloudError('offline', 'no connection') })() }
  let app = start(pc, { engine })
  await app.turn()
  await app.ready()
  await app.post('connect', join(base, { deviceName: 'Laptop' }))
  online = false
  await app.post('run', { kind: 'save' })
  const failed = async () => (await until(async () => {
    const now = await app.get('state')
    return !now.running && now.unfinished
  })).failed
  assert.equal(await failed(), 'offline')
  // As often as there is no connection.
  for (let again = 0; again < 5; again++) {
    const { endedAt } = (await app.get('state')).report
    await app.turn(false)
    app = start(pc, { engine })
    await app.turn()
    await app.ready()
    await until(async () => (await app.get('state')).report.endedAt !== endedAt, 'it is tried again')
    assert.equal(await failed(), 'offline')
  }
  online = true
  // Stopping a preview for a moment is not said of the run that waits.
  const paused = new Promise(resolve => {
    app.onEvent = () => {
      app.onEvent = null
      resolve(app.post('pause'))
    }
  })
  await app.post('preview', { kind: 'save' })
  await paused
  assert.deepEqual(await until(async () => (await app.get('state')).running), { ...(await app.get('state')).running, kind: 'preview_save', paused: true })
  await app.post('cancel')
  assert.equal((await until(async () => (await app.get('state')).unfinished)).paused, false)
  await app.turn(false)
  app = start(pc, { engine })
  await app.turn()
  await app.ready()
  await until(async () => (await app.get('state')).report?.end === 'done', 'it goes on')
  assert.equal((await app.get('state')).unfinished, null)
})

test('the login of a Nextcloud: the browser, cancelling it, connecting, and taking the password back', async () => {
  const base = world()
  const fake = await startFakeWebdav()
  fakes.push(fake)
  const pc = pcOf(base, 'Laptop')
  pc.life.start()
  const app = start(pc, { login: { sleep: () => new Promise(resolve => setTimeout(resolve, 5)), pauses: [1] } })
  await app.turn()
  await app.ready()
  const stands = async state => until(async () => (await app.get('state')).login?.state === state, state)
  const how = { access: { kind: 'nextcloud' }, password: PASSWORD, deviceName: 'Laptop' }

  assert.deepEqual(await app.refused('login', { address: fake.url }), [409, 'insecure_local', 'string'])
  assert.deepEqual(await app.refused('login', { address: 'ftp://nowhere' }), [400, 'invalid', 'string'])
  assert.deepEqual(await app.refused('connect', how), [409, 'no_login', 'string'])
  const { url } = await app.post('login', { address: fake.url, localHttp: true, deviceName: 'Laptop' })
  assert.ok(url.startsWith(`${fake.url}login/v2/flow/`))
  assert.equal(fake.login.agent, 'Void Code (Laptop)')
  await stands('waiting')
  await app.post('login/cancel')
  assert.equal((await app.get('state')).login, null)

  // Agreed to and then not wanted: this PC must not stay in the list of the Nextcloud.
  await app.post('login', { address: fake.url, localHttp: true })
  fake.login.grant = {}
  await stands('granted')
  await app.post('login/cancel')
  await until(() => fake.login.revoked, 'the password is taken back')

  fake.login.revoked = false
  await app.post('login', { address: fake.url, localHttp: true })
  fake.login.grant = {}
  await stands('granted')
  assert.deepEqual(await app.post('look', { access: how.access }), { ok: true, vault: false, known: false, changed: false, twins: [] })
  assert.deepEqual(await app.refused('connect', { ...how, password: 'kurz' }), [409, 'weak_password', 'string'])
  await stands('granted')
  // Cancelled while it connects: the password goes back when nothing came of it, and not from under a cloud that is set up.
  fake.inject(() => true, { hang: true })
  const connecting = app.refused('connect', how)
  await until(async () => (await app.get('state')).running?.kind === 'connect')
  await app.post('login/cancel')
  assert.equal(fake.login.revoked, false)
  await app.post('cancel')
  assert.deepEqual(await connecting, [409, 'cancelled', 'string'])
  await until(() => fake.login.revoked, 'the password is taken back')

  fake.login.revoked = false
  await app.post('login', { address: fake.url, localHttp: true })
  fake.login.grant = {}
  await stands('granted')
  assert.equal((await app.post('connect', how)).created, true)
  const state = await app.get('state')
  assert.deepEqual([state.connected, state.cloud, state.login], [true, { kind: 'nextcloud' }, null])
  assert.equal(fake.login.revoked, false)
  pc.say('thread:1', 'Hallo')
  await app.run('save')
  assert.deepEqual(await app.post('disconnect'), { ok: true, passwordRemoved: true, accessRemoved: true })
  assert.equal(fake.login.revoked, true)

  const said = [...app.seen, fs.readFileSync(LOG, 'utf8')].join('\n').replaceAll(url, '')
  for (const secret of [fake.password, fake.login.token, fake.address, fake.url, PASSWORD]) assert.ok(!said.includes(secret), secret)
})

test('connecting and a login whose server does not answer can be cancelled', async () => {
  const fake = await startFakeWebdav()
  fakes.push(fake)
  const pc = pcOf(world(), 'Laptop')
  pc.life.start()
  const app = start(pc)
  await app.turn()
  await app.ready()
  fake.inject(() => true, { hang: true }, 1000)
  const connecting = app.refused('connect', { access: { kind: 'webdav', address: fake.address, name: fake.user, password: fake.password, localHttp: true }, password: PASSWORD })
  await until(async () => (await app.get('state')).running?.kind === 'connect')
  await app.post('cancel')
  assert.deepEqual(await connecting, [409, 'cancelled', 'string'])
  const login = app.refused('login', { address: fake.url, localHttp: true })
  await until(async () => (await app.get('state')).login)
  await app.post('login/cancel')
  assert.deepEqual(await login, [409, 'cancelled', 'string'])
  const { connected, running, login: left } = await app.get('state')
  assert.deepEqual([connected, running, left], [false, null, null])
})

test('whoever has lost the password can begin anew, and the other PC comes along with the new one', async () => {
  const base = world()
  const [laptop, home] = [pcOf(base, 'Laptop'), pcOf(base, 'Heim-PC')]
  laptop.life.start()
  home.life.start()
  const a = start(laptop), b = start(home)
  await Promise.all([a.turn(), b.turn()])
  await Promise.all([a.ready(), b.ready()])
  await a.post('connect', join(base, { deviceName: 'Laptop' }))
  laptop.say('thread:1', 'vom Laptop')
  await a.run('save')

  const anew = join(base, { deviceName: 'Heim-PC', password: 'noch eine lange Passphrase' })
  assert.deepEqual(await b.refused('connect', anew), [409, 'wrong_password', 'string'])
  assert.equal((await b.post('connect', { ...anew, replaceVault: true })).created, true)
  home.say('thread:2', 'von daheim')
  await b.run('sync')
  // The laptop is told, and brings everything back once it knows the new password.
  await a.post('run', { kind: 'sync' })
  const { report } = await until(async () => {
    const now = await a.get('state')
    return !now.running && now.report?.end === 'failed' && now
  })
  assert.equal(report.error.code, 'other_vault')
  assert.equal((await a.post('connect', { ...anew, deviceName: 'Laptop' })).created, false)
  await a.run('sync')
  assert.deepEqual(Object.keys(laptop.titles()).sort(), ['thread:1', 'thread:2'])
  await b.run('sync')
  assert.deepEqual(Object.keys(home.titles()).sort(), ['thread:1', 'thread:2'])
})

test('another password from the window: checked, never repeated, and refused where no cloud is', async () => {
  const base = world()
  const [laptop, home] = [pcOf(base, 'Laptop'), pcOf(base, 'Heim-PC')]
  laptop.life.start()
  home.life.start()
  const a = start(laptop), b = start(home)
  await Promise.all([a.turn(), b.turn()])
  await Promise.all([a.ready(), b.ready()])
  const next = 'das ganz neue Passwort'
  assert.deepEqual(await a.refused('password', { password: next }), [409, 'not_connected', 'string'])
  await a.post('connect', join(base, { deviceName: 'Laptop' }))
  laptop.say('thread:1', 'Hallo')
  await a.run('save')
  assert.deepEqual(await a.refused('password'), [400, 'invalid', 'string'])
  assert.deepEqual(await a.refused('password', { password: 'zu kurz' }), [409, 'weak_password', 'string'])
  await a.post('password', { password: next })
  const { passwordOpen, twins, running } = await a.get('state')
  assert.deepEqual([passwordOpen, twins, running], [false, [], null])
  assert.deepEqual(await b.refused('connect', join(base)), [409, 'wrong_password', 'string'])
  await b.post('connect', join(base, { password: next, deviceName: 'Heim-PC' }))
  await b.run('fetch')
  assert.deepEqual(home.titles(), laptop.titles())
  // Forgotten on a PC that is still connected, whose way into the cloud has changed as well: it sets another one.
  const [own, moved] = ['cloud', 'umgezogen'].map(name => path.join(base, name))
  fs.renameSync(own, moved)
  const reset = join(base, { access: { kind: 'folder', folder: moved }, password: 'das dritte lange Passwort', deviceName: 'Laptop' })
  assert.deepEqual(await a.refused('connect', reset), [409, 'wrong_password', 'string'])
  assert.deepEqual(await a.post('connect', { ...reset, reset: true }), { ok: true, created: false })
  fs.renameSync(moved, own)
  await a.post('connect', { ...reset, access: join(base).access })
  // A new start behind the back of who has saved meanwhile is refused with a sentence.
  home.say('thread:2', 'eben erst')
  await b.run('save')
  const anew = join(base, { password: 'noch eine lange Passphrase', deviceName: 'Laptop', replaceVault: true })
  assert.deepEqual(await a.refused('connect', anew), [409, 'more_came', 'string'])
  assert.equal((await a.post('connect', { ...anew, unseen: true })).created, true)
  const said = [...a.seen, ...b.seen, fs.readFileSync(LOG, 'utf8')].join('\n')
  for (const secret of [next, PASSWORD, 'noch eine lange Passphrase', 'das dritte lange Passwort']) assert.ok(!said.includes(secret))
})

test('after connecting anew nobody reads of the refused sign-in before, and the run that is open goes on', async () => {
  const base = world(), pc = pcOf(base, 'Laptop')
  pc.life.start()
  let refuses = false
  const app = start(pc, { engine: { openRemote: (access, signal) => refuses ? { ...openAccess(access, signal), read: async () => { throw cloudError('denied', 'no') } } : openAccess(access, signal) } })
  await app.turn()
  await app.ready()
  await app.post('connect', join(base))
  pc.say('thread:1', 'Hallo')
  refuses = true
  await app.post('run', { kind: 'save' })
  const failed = await until(async () => {
    const now = await app.get('state')
    return !now.running && now.report && now
  })
  assert.deepEqual([failed.report.error.code, failed.unfinished.kind], ['denied', 'save'])
  refuses = false
  await app.post('connect', join(base))
  const now = await app.get('state')
  assert.deepEqual([now.report, now.unfinished.kind], [null, 'save'])

  // One the user does not want to go on with says so, whatever the run before it was.
  await app.post('cancel')
  const { report, unfinished } = await app.get('state')
  assert.deepEqual([report.kind, report.end, report.headline, unfinished], ['save', 'cancelled', 'Gestoppt. Was schon fertig ist, bleibt, der Rest folgt beim nächsten Mal.', null])
  // Nothing was open any more, so nothing was stopped either.
  await app.run('save')
  await app.post('cancel')
  assert.equal((await app.get('state')).report.end, 'done')
})

test('the choice of threads hears of a PC that has not fully arrived', async () => {
  const base = world()
  const [laptop, home] = [pcOf(base, 'Laptop'), pcOf(base, 'Heim-PC')]
  laptop.life.start()
  home.life.start()
  const a = start(laptop), b = start(home)
  await Promise.all([a.turn(), b.turn()])
  await Promise.all([a.ready(), b.ready()])
  await a.post('connect', join(base, { deviceName: 'Laptop' }))
  laptop.say('thread:1', 'Hallo')
  await a.run('save')
  await b.post('connect', join(base, { deviceName: 'Heim-PC' }))
  const { notes, waits, threads } = await b.preview('fetch')
  assert.deepEqual([notes, waits, threads.length], [[], false, 1])

  const devices = path.join(base, 'cloud', 'Void Code', 'devices')
  const [device] = fs.readdirSync(devices)
  const file = path.join(devices, device, fs.readdirSync(path.join(devices, device))[0])
  fs.writeFileSync(file, fs.readFileSync(file).subarray(0, 40))
  const cut = await b.preview('fetch')
  assert.deepEqual([cut.waits, cut.threads.length, cut.notes.length], [true, 0, 1])
  assert.match(cut.notes[0], /noch nicht ganz in der Cloud angekommen|beschädigt/)
})

test('notes that could not be opened are tried again when the user asks for it', async () => {
  const pc = pcOf(world(), 'Laptop')
  pc.life.start()
  // A file in the place of the data folder.
  fs.mkdirSync(path.dirname(pc.dir), { recursive: true })
  fs.rmSync(pc.dir, { recursive: true, force: true })
  fs.writeFileSync(pc.dir, '')
  const app = start(pc)
  await app.turn()
  await app.listening()
  await until(async () => (await app.get('state')).state === 'error')
  await app.post('retry')
  assert.equal((await app.get('state')).state, 'error')
  fs.rmSync(pc.dir)
  await app.post('retry')
  const { state, error } = await app.get('state')
  assert.deepEqual([state, error], ['ready', null])
})

test('the folders of the usual clouds are found by name, without waiting for a drive that is gone', async () => {
  const place = path.join(world(), 'user'), home = path.join(place, 'ada')
  const made = (...parts) => {
    const folder = path.join(...parts)
    fs.mkdirSync(folder, { recursive: true })
    return folder
  }
  const work = made(home, 'OneDrive - Example Ltd'), own = made(home, 'OneDrive'), dropbox = made(place, 'D', 'Dropbox')
  const nextcloud = made(home, 'Nextcloud'), google = made(place, 'G', 'Meine Ablage'), proton = made(home, 'Proton Drive', 'ada', 'My files')
  made(home, 'Nextcloud notes')
  fs.writeFileSync(path.join(home, 'Dropbox'), 'not a folder')
  fs.writeFileSync(path.join(made(place, 'roaming', 'Dropbox'), 'info.json'), JSON.stringify({ personal: { path: dropbox }, business: { path: path.join(place, 'gone') } }))
  const env = { OneDrive: work, OneDriveCommercial: work, OneDriveConsumer: own, APPDATA: path.join(place, 'roaming') }
  const drives = [path.join(place, 'X'), path.join(place, 'G')]
  assert.deepEqual(await findCloudFolders({ env, home, drives }), [
    { name: 'OneDrive', folder: own }, { name: 'OneDrive (Example Ltd)', folder: work }, { name: 'Dropbox', folder: dropbox },
    { name: 'Nextcloud', folder: nextcloud }, { name: 'Proton Drive', folder: proton }, { name: 'Google Drive', folder: google },
  ])
  assert.deepEqual(await findCloudFolders({ env: {}, home: path.join(place, 'nobody'), drives: [] }), [])
  const look = folder => folder.includes('Ablage') || folder.includes('My Drive') ? new Promise(() => {}) : Promise.resolve(folder === own)
  assert.deepEqual(await findCloudFolders({ env, home, drives, look, patienceMs: 50 }), [{ name: 'OneDrive', folder: own }])

  // The window gets them; a test copy only those that were made for a test.
  const pc = pcOf(world(), 'Laptop')
  pc.life.start()
  const app = start(pc, { env: { VOID_PORT_BASE: '30000' }, places: { env: {}, home, drives: [] } })
  await app.turn()
  await app.listening()
  assert.deepEqual((await app.get('clouds')).folders.map(({ name }) => name), ['OneDrive', 'OneDrive (Example Ltd)', 'Nextcloud', 'Proton Drive'])
  const outside = start(pcOf(world(), 'Laptop'), { env: { VOID_PORT_BASE: '30000' }, places: { env: { OneDrive: path.parse(root).root }, home: path.join(place, 'nobody'), drives: [] } })
  await outside.turn()
  await outside.listening()
  assert.deepEqual((await outside.get('clouds')).folders, [])
})

test('a test copy of the app only reaches a cloud that was made for the test', async () => {
  const env = { VOID_PORT_BASE: '30000' }
  const usual = { kind: 'folder', folder: path.join(path.parse(root).root, 'Nextcloud') }
  const nextcloud = { kind: 'webdav', address: 'https://cloud.example.test/' }
  assert.deepEqual([usual, nextcloud].map(access => cloudAllowed(access, {})), [true, true])
  assert.deepEqual([usual, nextcloud, null, { kind: 'folder', folder: path.join(root, '..', '..') }, { kind: 'webdav', address: 'http://192.168.1.2/' }].map(access => cloudAllowed(access, env)), [false, false, false, false, false])
  assert.deepEqual([{ kind: 'folder', folder: path.join(root, 'cloud') }, { kind: 'webdav', address: 'http://127.0.0.1:81/x' }].map(access => cloudAllowed(access, env)), [true, true])

  const pc = pcOf(world(), 'Laptop')
  pc.life.start()
  const app = start(pc, { env })
  await app.turn()
  await app.ready()
  const refused = [409, 'test_copy', 'string']
  assert.deepEqual(await app.refused('connect', { access: usual, password: PASSWORD }), refused)
  assert.deepEqual(await app.refused('login', { address: nextcloud.address }), refused)
  // Also when it was made from the user's own data folder, access and all.
  await app.turn(false)
  await createSecrets({ dir: pc.dir, platform: 'test', store }).save({ access: { ...nextcloud, name: 'ada', password: 'x', login: nextcloud.address }, vault: { id: '1'.repeat(32), dataKey: '', revision: 1 }, name: 'Laptop' })
  await app.turn(true)
  await app.ready()
  await app.post('run', { kind: 'save' })
  const { report } = await until(async () => {
    const now = await app.get('state')
    return now.report && now
  })
  assert.equal(report.error.code, 'test_copy')
  assert.deepEqual(await app.post('disconnect'), { ok: true, passwordRemoved: false, accessRemoved: true })
})

test('without a usable port it stays off instead of taking the one of the real app', async () => {
  const pc = pcOf(world(), 'Laptop')
  const service = createCloudSyncService({ dataDir: pc.dir, enabled: () => true, deps: { env: { VOID_PORT_BASE: 'nonsense' } } })
  await service.settle()
  assert.deepEqual([service.status(), service.address() ?? null], [null, null])
})

test('in the app it is there but off, and its switch works', { skip: process.platform !== 'win32' && 'Windows only for now' }, async () => {
  const features = path.join(import.meta.dirname, '..', 'features')
  const meta = { id: 'cloud-sync', ...JSON.parse(fs.readFileSync(path.join(features, 'cloud-sync', 'feature.json'), 'utf8')) }
  const pc = pcOf(world(), 'Laptop')
  pc.life.start()
  globalThis[Symbol.for('void.cloud-sync.v1')] = pc.life.bridge
  const port = await freePort()
  process.env.VOID_PORT_BASE = String(port - 4)
  const host = createHost({ featuresDir: features, features: [meta], stateFile: path.join(root, 'extensions.json') })
  const data = path.join(voidHome, 'void', 'cloud-sync')
  const turn = enabled => host.handle('POST', '/v1/extensions/cloud-sync/enabled', { enabled })
  const state = async () => (await fetch(`http://127.0.0.1:${port}/v1/cloud-sync/state`)).json()
  try {
    await host.load()
    const [, { extensions }] = await host.handle('GET', '/v1/extensions')
    assert.deepEqual(extensions.map(({ id, name, panel, enabled }) => [id, name, panel, enabled]), [['cloud-sync', 'Cloud Sync', 'cloud-sync', false]])
    assert.equal(await host.isNewToUser('cloud-sync'), true)
    assert.equal(fs.existsSync(data), false)
    await assert.rejects(state())
    const [status, { extension }] = await turn(true)
    assert.deepEqual([status, extension.enabled, extension.ready, extension.loadError], [200, true, true, null])
    await until(async () => (await state()).state === 'ready')
    const [, { extension: known }] = await host.handle('POST', '/v1/extensions/cloud-sync/check')
    assert.deepEqual(known.checks.map(({ id, state }) => [id, state]), [['cloud', 'missing']])
  } finally {
    await turn(false)
    delete process.env.VOID_PORT_BASE
    delete globalThis[Symbol.for('void.cloud-sync.v1')]
  }
  await assert.rejects(state())
  fs.rmSync(data, { recursive: true })
})
