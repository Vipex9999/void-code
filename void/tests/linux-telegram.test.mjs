// Telegram Remote in Void Code's app on Linux: the token lies in the user's keyring or nowhere, a keyring that is locked
// or comes later is waited for, T3's voices speak, and a server in the WSL starts nothing. With stand-ins for the keyring
// (lib/fake-keyring.mjs), for Telegram and for Electron.
import './lib/isolate.mjs'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { computer } from './lib/fake-keyring.mjs'
import { startFakeBotApi } from './fixtures/telegram/fake-bot-api.mjs'
import { createSecrets, KEYRING_ACCOUNT } from '../features/telegram/lib/secrets.mjs'
import { createTelegramService } from '../features/telegram/service.mjs'
import { createVoice } from '../features/telegram/lib/voice.mjs'
import { SERVICE } from '../extensions/secrets/keyring.mjs'
import extension from '../features/telegram/extension.mjs'

const { createPresence } = createRequire(import.meta.url)('../features/telegram/presence.cjs')
const LINUX = { platform: 'linux', electron: '44.10.1' }
const ENTRY = `${SERVICE}/${KEYRING_ACCOUNT}`

let bot
before(async () => { bot = await startFakeBotApi({ longPollMaxMs: 250 }) })
after(() => bot.close())

async function until(fn, what) {
  const end = Date.now() + 15_000
  for (;;) {
    const value = await fn()
    if (value) return value
    assert.ok(Date.now() < end, `timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

/** The service on that computer; `stop` and a second one with the same folder are a restart of the app. */
async function start(t, pc, { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-tg-linux-')), on = false, system = LINUX, timing = {} } = {}) {
  const lines = []
  let enabled = on
  const service = createTelegramService({
    dataDir: path.join(dir, 'telegram'), t3Home: dir, enabled: () => enabled, env: { VOID_TELEGRAM_BASE_URL: bot.baseUrl }, pcName: 'Werkbank', ...system,
    secrets: createSecrets({ dir: path.join(dir, 'telegram'), ...system, keyring: { run: pc.run, library: pc.library, loadMs: 60, saveMs: 60 } }),
    logSink: (level, line) => lines.push(line), createT3: () => { throw new Error('no T3 here') }, timing: { secretRetryMs: 40, ...timing },
    libTiming: { poller: { longPollS: 1, backoffMs: [50] } },
  })
  await service.listen(0)
  t.after(() => service.stop())
  const call = async (method, route, body) => {
    const answer = await fetch(`http://127.0.0.1:${service.port}/v1/telegram/${route}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: answer.status, ...(await answer.json()) }
  }
  return { dir, service, lines, call, state: () => call('GET', 'state'), turnOn: () => { enabled = true; return service.setEnabled(true) } }
}
const everything = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => fs.readFileSync(path.join(entry.parentPath, entry.name), 'latin1')).join('\n')

test('the token goes into the keyring, never into a file, and is there after a restart', async t => {
  const pc = computer()
  const first = await start(t, pc)
  await until(async () => (await first.state()).connection.state === 'not_set_up', 'the start')
  const given = await first.call('POST', 'token', { token: bot.token })
  assert.equal(given.status, 200, JSON.stringify(given))
  assert.deepEqual([...pc.kept.keys()], [ENTRY])
  await first.service.stop()
  const secret = bot.token.split(':')[1]
  for (const text of [everything(first.dir), first.lines.join('\n'), pc.calls.join('\n')]) assert.ok(!text.includes(secret))

  const second = await start(t, pc, { dir: first.dir })
  const state = await until(async () => { const now = await second.state(); return now.configured && now }, 'the token')
  assert.equal(state.token, `${bot.token.split(':')[0]}:••••`)
  assert.equal(state.platform, 'linux')
})

test('without a keyring Telegram Remote stays off, says why, stores nothing and does not even ask Telegram', async t => {
  const pc = computer({ service: null })
  const app = await start(t, pc, { on: true })
  await until(async () => (await app.state()).connection.state === 'no_keyring', 'the reason')
  const calls = bot.calls.length
  const given = await app.call('POST', 'token', { token: bot.token })
  assert.deepEqual([given.status, given.error], [409, 'no_keyring'])
  assert.equal(bot.calls.length, calls)
  assert.equal(pc.kept.size + pc.kernel.size + pc.touched, 0)
  assert.ok(!everything(app.dir).includes(bot.token.split(':')[1]))
  // Installed meanwhile: it is noticed without a restart.
  pc.service = 'running'
  await until(async () => (await app.state()).connection.state === 'not_set_up', 'the new keyring')
})

test('a store that only looks like one counts as none', async t => {
  const pc = computer()
  pc.writesElsewhere = true
  const app = await start(t, pc)
  const given = await app.call('POST', 'token', { token: bot.token })
  assert.deepEqual([given.status, given.error], [409, 'no_keyring'])
  assert.equal(pc.kept.size + pc.kernel.size, 0)
  assert.equal((await app.state()).configured, false)
})

test('a locked keyring: switched off nobody is asked, switched on once, nothing is deleted, and it goes on once it is open', async t => {
  const pc = computer()
  const first = await start(t, pc)
  assert.equal((await first.call('POST', 'token', { token: bot.token })).status, 200)
  await first.service.stop()

  pc.locked = true
  pc.answer = async () => 'closed'
  const app = await start(t, pc, { dir: first.dir })
  await until(async () => (await app.state()).connection.state === 'keyring_locked', 'the lock')
  await new Promise(resolve => setTimeout(resolve, 200))
  assert.equal(pc.asked, 0, 'nobody needs it yet')
  await app.turnOn()
  assert.equal(pc.asked, 1)
  await new Promise(resolve => setTimeout(resolve, 200))
  assert.equal(pc.asked, 1, 'a question the user closed is not asked again')
  await app.call('POST', 'retry', {})
  assert.equal(pc.asked, 2, 'but when they press the button')
  assert.equal(pc.kept.size, 1)
  const { secretsError, configured } = await app.state()
  assert.deepEqual([secretsError, configured], [null, false])

  // Unlocked elsewhere, and nobody has the page open.
  pc.locked = false
  const before = bot.callsOf('getUpdates').length
  await until(() => bot.callsOf('getUpdates').length > before, 'the poller')
  assert.equal(pc.asked, 2)
})

test('a locked keyring that names nothing: the bot counts as stored, and it goes on by itself once it is open', async t => {
  const pc = computer()
  const first = await start(t, pc)
  assert.equal((await first.call('POST', 'token', { token: bot.token })).status, 200)
  await first.service.stop()

  Object.assign(pc, { locked: true, hides: true })
  const app = await start(t, pc, { dir: first.dir })
  await app.turnOn()
  await until(async () => (await app.state()).connection.state === 'keyring_locked', 'the lock')
  assert.equal(pc.kept.size, 1)
  const before = bot.callsOf('getUpdates').length
  pc.locked = false
  await until(() => bot.callsOf('getUpdates').length > before, 'the poller')
  assert.equal(pc.asked, 0)
})

test('a locked keyring that names nothing, and no bot was ever set up: nothing is claimed', async t => {
  const pc = Object.assign(computer(), { locked: true, hides: true })
  const app = await start(t, pc)
  await app.turnOn()
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal((await app.state()).connection.state, 'not_set_up')
})

test('a server in the WSL or without the app starts nothing', async t => {
  const pc = computer()
  const wsl = { platform: 'linux', electron: undefined }
  const service = createTelegramService({ dataDir: path.join(os.tmpdir(), 'void-tg-never'), t3Home: os.tmpdir(), enabled: () => true, env: {}, ...wsl })
  assert.equal(await service.start(), 'off')
  assert.equal(service.port, null)
  assert.equal(fs.existsSync(path.join(os.tmpdir(), 'void-tg-never')), false)
  const store = createSecrets({ dir: os.tmpdir(), ...wsl, keyring: { run: pc.run, library: pc.library } })
  await assert.rejects(store.save({ botToken: 'x' }), { code: 'unsupported_platform' })
  assert.equal(pc.calls.length + pc.touched, 0)
  await service.stop()
})

test('the extension itself starts nothing where the app is not, whatever its switch says', { skip: process.platform === 'win32' }, async () => {
  // These tests run in a plain Node.js, just like a server in the WSL.
  const ctx = { paths: { data: path.join(os.tmpdir(), 'void-tg-never'), base: os.tmpdir() }, enabled: () => true, option: () => undefined, text: (en, de) => ({ en, de }) }
  extension.start(ctx)
  const checks = await extension.checks(ctx)
  assert.deepEqual(checks.map(check => [check.id, check.state]), [['platform', 'error']])
  assert.equal(fs.existsSync(ctx.paths.data), false)
})

test('the voice: T3 speaks, whatever was chosen, and the settings say so', async t => {
  const app = await start(t, computer())
  assert.equal((await app.state()).settings.voiceEngine, 't3')
  await app.call('POST', 'settings', { voiceEngine: 'system' })
  assert.equal((await app.state()).settings.voiceEngine, 't3')
  const asked = []
  const t3 = { http: async route => { asked.push(route); return { ok: true, status: 200, data: { models: [] } } } }
  const logs = []
  const voice = createVoice({ t3, systemVoice: { supported: false }, dir: path.join(app.dir, 'voice'), settings: () => ({ voiceEngine: 'system' }), log: (level, line) => logs.push(line) })
  assert.deepEqual(await voice.speak('Fertig.'), { ok: false, reason: 'no_voice' })
  assert.deepEqual(asked, ['/api/voice/synthesis/local/models'])
  assert.ok(!logs.join().includes('Windows'))
})

// ---- presence.cjs ----

/** What presence.cjs reports with that desktop: at(ms) is one report at that time. */
async function desktop(t, platform) {
  const got = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    got.push(JSON.parse(Buffer.concat(chunks)))
    res.end('{"ok":true,"keepAwake":false}')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-tg-pres-'))
  fs.writeFileSync(path.join(dir, 'token'), 'x')
  t.after(() => server.close())
  const pc = { now: 0, idle: 0, state: 'active', focused: true }
  const electron = {
    app: new EventEmitter(), powerSaveBlocker: { start: () => 1, stop() {} },
    powerMonitor: Object.assign(new EventEmitter(), { getSystemIdleTime: () => pc.idle, getSystemIdleState: () => pc.state }),
    BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => (pc.focused ? {} : null) },
  }
  const presence = createPresence({ electron, platform, now: () => pc.now, port: server.address().port, tokenFile: path.join(dir, 'token'), log: () => {} })
  return { pc, async at(ms) { pc.now = ms; await presence.report(); const { ts, ...report } = got.at(-1); return report } }
}

test('presence on Linux: the idle time of the desktop, where it gives one', async t => {
  const { pc, at } = await desktop(t, 'linux')
  pc.idle = 200
  pc.focused = false
  assert.deepEqual(await at(10_000), { idleSec: 200, state: 'active', locked: false })
  pc.idle = 0
  assert.deepEqual(await at(900_000), { idleSec: 0, state: 'active', locked: false }, 'once seen, a zero is a zero')
  pc.state = 'locked'
  assert.equal((await at(905_000)).locked, true)
})

test('presence on Linux: a desktop that always says 0 is judged by the window in front, and says so', async t => {
  const { pc, at } = await desktop(t, 'linux')
  assert.deepEqual(await at(600_000), { idleSec: 0, state: 'active', locked: false, byWindow: true })
  pc.focused = false
  assert.equal((await at(660_000)).idleSec, 60)
  assert.equal((await at(790_000)).idleSec, 190)
  pc.focused = true
  assert.equal((await at(795_000)).idleSec, 0)
  pc.state = 'locked'
  assert.deepEqual(await at(800_000), { idleSec: 0, state: 'locked', locked: true, byWindow: true })
})

test('presence on Windows: as before, whatever window is in front', async t => {
  const { pc, at } = await desktop(t, 'win32')
  pc.focused = false
  assert.deepEqual(await at(900_000), { idleSec: 0, state: 'active', locked: false })
})

test('the page learns that the window decides', async t => {
  const app = await start(t, computer())
  const report = body => fetch(`http://127.0.0.1:${app.service.port}/v1/telegram/presence`, { method: 'POST', headers: { 'x-void-token': app.service.presenceToken }, body: JSON.stringify(body) })
  assert.equal((await app.state()).presenceByWindow, false)
  await report({ idleSec: 0, state: 'active', locked: false, byWindow: true })
  assert.equal((await app.state()).presenceByWindow, true)
  await report({ event: 'resume' })
  assert.equal((await app.state()).presenceByWindow, true)
  await report({ idleSec: 5, state: 'active', locked: false })
  assert.equal((await app.state()).presenceByWindow, false)
})
