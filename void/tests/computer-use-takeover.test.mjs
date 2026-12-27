// Two Void Code servers on one computer, as during a restart: Computer Use of the new one waits for the port, and until it
// has it, everything on this computer stays the old one's: the token, the windows it put aside, the files the agents
// start and the engine. On ports of their own; the real engine is never started.
//   node --test void/tests/computer-use-takeover.test.mjs
import { root, home } from './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { waitForPort } from '../extensions/ports.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const listening = server => new Promise(resolve => server.once('listening', resolve))
const eventually = async (what, ok, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (await ok()) return
  assert.fail(`${what} did not happen`)
}

// Stands for the old server in the test of the extension. The service reads its port as it loads, so nothing may load it
// before that is set.
const before = http.createServer((req, res) => res.end('old')).listen(0, '127.0.0.1')
await listening(before)
// Only the test for Windows closes it; elsewhere it must not keep this file running for ever.
before.unref()
const ownPort = before.address().port
process.env.VOID_PORT_BASE = String(ownPort - 2)
const { setup } = await import('./lib/computer-engine.mjs')
assert.equal((await import('../features/computer-use/service.mjs')).PORT, ownPort)

test('a second service leaves the token and the windows alone until it has the port; then it takes over at once', async t => {
  const dataDir = path.join(root, 'shared')
  const read = name => fs.readFileSync(path.join(dataDir, name), 'utf8')
  const old = setup({ options: { dataDir } })
  const server = old.svc.listen(0)
  await listening(server)
  const { port } = server.address()
  const ask = async token => (await fetch(`http://127.0.0.1:${port}/v1/thread`, { method: 'POST', headers: { 'x-void-token': token }, body: '{"thread":"t"}' })).status
  assert.equal(read('token'), old.svc.token)
  // A thread of the old server is at work: the music is put aside.
  assert.ok(!(await old.run('screenshot')).isError)
  assert.deepEqual(JSON.parse(read('hidden.json')), { hwnds: [3] })

  const next = setup({ options: { dataDir } })
  const waiting = next.svc.listen(port)
  waitForPort(waiting, port, { retryMs: 30 })
  t.after(async () => {
    waiting.closeAllConnections()
    waiting.close()
    await next.close()
    await old.close()
  })
  await sleep(300)
  assert.equal(waiting.listening, false)
  assert.equal(read('token'), old.svc.token, 'the token of the one that answers')
  assert.equal(await ask(read('token')), 200)
  assert.deepEqual(next.calls, [], 'the window that was put aside stays there')
  assert.deepEqual(JSON.parse(read('hidden.json')), { hwnds: [3] })
  // The old one goes on meanwhile, and measures it.
  await old.svc.release('test')
  assert.ok(!(await old.run('screenshot')).isError)
  await old.svc.metricsWritten()

  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  await listening(waiting)
  assert.equal(read('token'), next.svc.token, 'before anybody is answered')
  // What is asked at once comes after the windows were given back, so that these are not forgotten again.
  assert.ok(!(await next.run('screenshot')).isError)
  assert.deepEqual([await ask(old.svc.token), await ask(next.svc.token)], [401, 200])
  assert.deepEqual(next.calls[0], { cmd: 'restore', hwnds: [3] })
  assert.equal(next.commands().filter(cmd => cmd === 'restore').length, 1)
  await next.svc.metricsWritten()
  const takes = read('metrics.jsonl').trim().split('\n').map(line => JSON.parse(line).take)
  assert.deepEqual(takes, [1, 2, 3], 'the numbers go on after those of the old one')
})

const EXTENSION = new URL('../features/computer-use/extension.mjs', import.meta.url).href
const RUNTIME = new URL('../extensions/runtime.mjs', import.meta.url).href
const FILES = ['mcp.mjs', 'service.json', 'void-computer-agents.cmd', 'token']

test("the agents' files and the engine are the old server's until the port is free", { skip: process.platform !== 'win32' }, async () => {
  const { default: extension } = await import(EXTENSION)
  const { readJson, writeJson } = await import(RUNTIME)
  const data = path.join(root, 'extension')
  const engine = path.join(data, 'engine', 'of-the-old-one', 'VoidComputer.exe')
  fs.mkdirSync(path.dirname(engine), { recursive: true })
  for (const file of [...FILES.map(name => path.join(data, name)), engine]) fs.writeFileSync(file, 'old')
  const built = []
  const run = async (program, args) => {
    built.push(program)
    // The compiler: only its result, a file that no program is made from.
    fs.writeFileSync(args.find(arg => arg.startsWith('/out:')).slice(5), '')
    return { code: 0 }
  }
  const ctx = { paths: { data, base: root, claude: path.join(home, '.claude'), home }, enabled: () => true, option: () => false, readJson, writeJson, run }
  await extension.start(ctx)
  await sleep(300)
  const now = () => FILES.map(name => fs.readFileSync(path.join(data, name), 'utf8'))
  assert.deepEqual(now(), FILES.map(() => 'old'))
  assert.deepEqual([built.length, fs.existsSync(engine)], [0, true])

  await new Promise(resolve => {
    before.close(resolve)
    before.closeAllConnections()
  })
  const answers = () => fetch(`http://127.0.0.1:${ownPort}/v1/health`).then(res => res.json(), () => null)
  await eventually('the takeover', async () => (await answers())?.ok)
  const [mcp, service, launcher, token] = now()
  assert.equal(mcp, fs.readFileSync(new URL('../features/computer-use/mcp.mjs', import.meta.url), 'utf8'))
  assert.deepEqual(JSON.parse(service), { port: ownPort })
  assert.match(launcher, /mcp\.mjs/)
  assert.match(token, /^[0-9a-f]{48}$/)
  await eventually('the new engine', () => built.length === 1 && !fs.existsSync(engine))
})

test('a token file that does not say ours is put right by the first agent that is refused, not only by a restart', async t => {
  const { svc, close } = setup({ options: { dataDir: path.join(root, 'healed') } })
  const server = svc.listen(0)
  await listening(server)
  t.after(async () => {
    server.closeAllConnections()
    server.close()
    await close()
  })
  const file = path.join(root, 'healed', 'token')
  // As mcp.mjs does it: the file is read before each request.
  const ask = async () => (await fetch(`http://127.0.0.1:${server.address().port}/v1/thread`, { method: 'POST', headers: { 'x-void-token': fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '' }, body: '{"thread":"t"}' })).status
  assert.equal(await ask(), 200)
  for (const spoil of [() => fs.writeFileSync(file, 'of another server'), () => fs.rmSync(file)]) {
    spoil()
    assert.deepEqual([await ask(), await ask()], [401, 200])
  }
})

test('with a free port all of it is in place when the extension has started', { skip: process.platform !== 'win32' }, async () => {
  const probe = http.createServer().listen(0, '127.0.0.1')
  await listening(probe)
  const { port } = probe.address()
  await new Promise(resolve => probe.close(resolve))
  const data = path.join(root, 'alone')
  const script = path.join(root, 'alone.mjs')
  fs.writeFileSync(script, `
import fs from 'node:fs'
import path from 'node:path'
const { default: extension } = await import(${JSON.stringify(EXTENSION)})
const { readJson, writeJson } = await import(${JSON.stringify(RUNTIME)})
const data = ${JSON.stringify(data)}
await extension.start({ paths: { data, base: data, claude: data, home: data }, enabled: () => true, option: () => false, readJson, writeJson, run: () => { throw new Error('nothing to build') } })
console.log(JSON.stringify(${JSON.stringify(FILES)}.filter(name => fs.existsSync(path.join(data, name)))))
`)
  const said = await new Promise((resolve, reject) => execFile(process.execPath, [script], { env: { ...process.env, VOID_PORT_BASE: String(port - 2) }, windowsHide: true, timeout: 30_000 }, (error, stdout, stderr) => (error ? reject(new Error(`${error.message}\n${stderr}`)) : resolve(stdout))))
  assert.deepEqual(JSON.parse(said), FILES)
})
