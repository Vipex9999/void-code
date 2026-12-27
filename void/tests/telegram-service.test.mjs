// The Telegram service end to end: the real service (HTTP, poller, outbox, pairing, watcher, notifier, responder,
// commands) against a fake Bot API and a fake T3, plus presence.cjs against a fake Electron. Nothing here starts
// Void Code, T3 or Electron, uses ports 24860-24863 or talks to api.telegram.org.
import './lib/isolate.mjs'
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import net from 'node:net'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import {
  createTelegramService, pollingAllowed, validateSettings, mediaFileName, botDisplayName, storePairingRepo, windowOrigin, activeOnPc,
} from '../features/telegram/service.mjs'
import { openStore } from '../features/telegram/lib/store.mjs'
import { createT3Client } from '../features/telegram/lib/t3client.mjs'
import { decodeCallback, CB } from '../features/telegram/lib/render.mjs'
import { createImageRenderer } from '../features/telegram/lib/imagecards.mjs'
import { createPairing } from '../features/telegram/lib/pairing.mjs'
import { startFakeBotApi } from './fixtures/telegram/fake-bot-api.mjs'
import { createFakeT3, sampleThread, sampleProject } from './fixtures/telegram/fake-t3.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FAKE_CLI = path.join(HERE, 'fixtures', 'telegram', 'fake-t3.mjs')
const require = createRequire(import.meta.url)
const { createPresence } = require('../features/telegram/presence.cjs')

const OWNER = 4242
const STRANGER = 666
const T3_TIMING = { backoffMinMs: 20, backoffMaxMs: 150, readyWaitMs: 8000, requestTimeoutMs: 8000, cliTimeoutMs: 20_000 }
const iso = ms => new Date(ms).toISOString()

/** Waits until fn() returns something truthy. */
async function until(fn, { timeoutMs = 8000, what = 'condition' } = {}) {
  const end = Date.now() + timeoutMs
  for (;;) {
    const value = await fn()
    if (value) return value
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Secrets in memory (DPAPI is tested in telegram-pairing); records what was saved. */
function memorySecrets(initial = null) {
  let value = initial
  return {
    saved: [],
    async load() {
      return value
    },
    async save(v) {
      value = structuredClone(v)
      this.saved.push(value)
    },
    async remove() {
      value = null
    },
  }
}

/** A plain HTTP call, so the test decides about Origin and Host (fetch would not let it). */
function request(port, method, pathname, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body)
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers: { ...(data ? { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers } }, res => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', c => (text += c))
      res.on('end', () => {
        let json = null
        try {
          json = text ? JSON.parse(text) : null
        } catch {}
        resolve({ status: res.statusCode, headers: res.headers, json, text })
      })
    })
    req.on('error', reject)
    req.end(data ?? undefined)
  })
}

function questionProjection(id = 'q-1') {
  return {
    runtimeRequests: [{ id, kind: 'user_input', status: 'pending', responseCapability: { type: 'live', providerSessionId: 's' }, createdAt: iso(Date.now() - 1000) }],
    turnItems: [{ id: `item-${id}`, type: 'user_input_request', requestId: id, runId: 'run-1', status: 'waiting', questions: [{ id: 'q1', header: 'Tokens', question: 'Sollen die alten Tokens ungültig werden?', options: [{ label: 'Ja, alle sofort', description: '' }, { label: 'Nur inaktive', description: '' }] }] }],
  }
}
function approvalProjection(id = 'a-1') {
  return {
    runtimeRequests: [{ id, kind: 'command', status: 'pending', responseCapability: { type: 'live', providerSessionId: 's', supportsFeedback: true }, createdAt: iso(Date.now() - 1000) }],
    turnItems: [{ id: `item-${id}`, type: 'approval_request', requestId: id, requestKind: 'command', prompt: 'npm run db:migrate', runId: 'run-1', status: 'waiting' }],
  }
}
const waitingThread = (id, request, extra = {}) =>
  sampleThread({ id, title: `Thread ${id}`, status: 'waiting', latestRunId: 'run-1', activeRunId: 'run-1', pendingRuntimeRequest: { id: request.id, kind: request.kind, createdAt: iso(Date.now() - 1000) }, ...extra })

describe('the Telegram service against a fake Telegram and a fake T3', () => {
  let bot
  before(async () => {
    bot = await startFakeBotApi({ longPollMaxMs: 250 })
  })
  after(async () => {
    await bot?.close()
  })

  /**
   * A service on an ephemeral port with its own data folder. `paired` runs the real setup (token, pairing link,
   * /start, confirm); `on` switches the extension on afterwards.
   */
  async function harness(t, { paired = false, on = false, env = null, secrets = memorySecrets(), dataDir = null, home = null, fakeT3 = null, threads = null, keep = false, switchedOn = false, voice = null, pinTiming = null } = {}) {
    bot.reset()
    home ??= fs.mkdtempSync(path.join(os.tmpdir(), 'void-tg-svc-'))
    const fake = fakeT3 ?? (await createFakeT3({ home }))
    if (threads) fake.setSnapshot({ threads, projects: [sampleProject()] })
    dataDir ??= path.join(home, 'void', 'telegram')
    const lines = []
    // switchedOn: the host reports the switch as on from the very start, as after a restart of an extension that
    // was on. Without it a restart test races the first poll round against turnOn().
    let enabled = switchedOn
    const svc = createTelegramService({
      dataDir,
      t3Home: home,
      enabled: () => enabled,
      env: env ?? { VOID_TELEGRAM_BASE_URL: bot.baseUrl },
      secrets,
      pcName: 'Werkbank',
      uiLang: () => 'de',
      logSink: (level, line) => lines.push(`${level} ${line}`),
      createT3: opts => createT3Client({ ...opts, execPath: process.execPath, binPath: FAKE_CLI, timing: T3_TIMING }),
      timing: { backAgainDelayMs: 100 },
      libTiming: { poller: { longPollS: 1, backoffMs: [50, 100, 200] }, outbox: { minGapMs: 0, backoffMs: [50, 100, 200] }, notifier: { tickMs: 100 }, ...(pinTiming ? { pinbar: pinTiming } : {}) },
      ...(voice ? { voice } : {}),
    })
    const role = await svc.listen(0)
    const h = {
      svc, fake, home, dataDir, lines, secrets, role,
      get port() {
        return svc.port
      },
      api: (method, pathname, opts) => request(svc.port, method, pathname, opts),
      presence: body => request(svc.port, 'POST', '/v1/telegram/presence', { body, headers: { 'x-void-token': svc.presenceToken } }),
      async turnOn() {
        enabled = true
        await svc.setEnabled(true)
      },
      async turnOff() {
        enabled = false
        await svc.setEnabled(false)
      },
      async close() {
        await svc.stop()
      },
    }
    t.after(async () => {
      await svc.stop()
      if (!keep) {
        if (!fakeT3) await fake.close()
        try {
          fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
        } catch {}
      }
    })
    if (paired) await pair(h)
    if (on) await h.turnOn()
    return h
  }

  /**
   * One T3 home for two service lifetimes (restart tests). node:test runs after-hooks in the order they were
   * added, so this one stops the services itself before it removes the folder.
   */
  async function sharedHome(t) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'void-tg-svc-'))
    const fake = await createFakeT3({ home })
    const list = []
    t.after(async () => {
      for (const h of list) await h.close().catch(() => {})
      await fake.close()
      try {
        fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      } catch {}
    })
    return { home, fake, services: { add: h => (list.push(h), h) } }
  }

  async function pair(h) {
    const token = await h.api('POST', '/v1/telegram/token', { body: { token: bot.token } })
    assert.equal(token.status, 200, JSON.stringify(token.json))
    const start = await h.api('POST', '/v1/telegram/pairing/start', { body: {} })
    assert.equal(start.status, 200, JSON.stringify(start.json))
    const nonce = new URL(start.json.deepLink).searchParams.get('start')
    bot.pushMessage({ chatId: OWNER, fromId: OWNER, text: `/start ${nonce}` })
    await until(async () => (await h.api('GET', '/v1/telegram/pairing/status')).json?.session?.candidate, { what: 'the pairing candidate' })
    const confirm = await h.api('POST', '/v1/telegram/pairing/confirm', { body: { fromId: OWNER } })
    assert.equal(confirm.status, 200, JSON.stringify(confirm.json))
    return { token, start, confirm }
  }

  const sentTexts = () => bot.sent(OWNER).map(m => m.text ?? '')
  const cardsOfKind = kind => bot.sent(OWNER).filter(m => (m.reply_markup?.inline_keyboard ?? []).flat().some(b => decodeCallback(b.callback_data)?.kind === kind))
  const buttonOf = (msg, test) => (msg.reply_markup?.inline_keyboard ?? []).flat().find(b => test(decodeCallback(b.callback_data)))

  test('setup: the token is checked and stored, only masked anywhere; the pairing link pairs; the bot is set up flat', async t => {
    const h = await harness(t)
    assert.equal(h.role, 'active')
    const { token, start, confirm } = await pair(h)
    const id = bot.token.split(':')[0]
    assert.equal(token.json.token, `${id}:••••`)
    assert.equal(token.json.bot.username, 'void_test_bot')
    assert.equal(h.secrets.saved.at(-1).botToken, bot.token, 'stored through secrets only after getMe worked')
    assert.match(h.secrets.saved.at(-1).installSecret, /^[0-9a-f]{64}$/)
    assert.match(start.json.deepLink, /^https:\/\/t\.me\/void_test_bot\?start=p_/)
    assert.match(start.json.code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/)
    assert.equal(confirm.json.owner.via, 'link')
    // Welcome in the chat and the flat Phase-1 bot settings.
    await until(() => sentTexts().some(s => /Werkbank/.test(s)), { what: 'the welcome card' })
    await until(() => bot.callsOf('setMySettings').length && bot.callsOf('getMe').length >= 2, { what: 'the bot setup' })
    const settings = bot.lastCall('setMySettings').params
    assert.equal(settings.can_join_groups, false)
    assert.equal(settings.callback_query_mode, 'default')
    assert.equal(settings.has_topics_enabled, undefined, 'Phase 1 leaves topics alone')
    assert.equal(bot.lastCall('setMyName').params.name, 'Void Code · Werkbank')
    const langs = bot.callsOf('setMyCommands').map(c => c.params.language_code ?? 'default').sort()
    assert.deepEqual(langs, ['de', 'default', 'en'])
    // The token appears nowhere the window or a log could show it.
    const state = await h.api('GET', '/v1/telegram/state')
    const diagnostics = await h.api('GET', '/v1/telegram/diagnostics')
    for (const text of [state.text, diagnostics.text, h.lines.join('\n'), JSON.stringify(h.svc.state())]) {
      assert.ok(!text.includes(bot.token), 'token leaked')
      assert.ok(!text.includes(bot.token.split(':')[1]), 'token secret part leaked')
    }
    assert.equal(state.json.owner.username, null)
    assert.equal(state.json.token, `${id}:••••`)
  })

  test('a wrong token is refused and nothing is stored', async t => {
    const h = await harness(t)
    const r = await h.api('POST', '/v1/telegram/token', { body: { token: ['123456789', 'AAThisIsNotTheRightTokenAtAll_abcdefgh'].join(':') } })
    assert.equal(r.status, 400)
    assert.equal(r.json.error, 'invalid')
    assert.equal(h.secrets.saved.length, 0)
    const garbage = await h.api('POST', '/v1/telegram/token', { body: { token: 'hello' } })
    assert.equal(garbage.json.error, 'no_token')
  })

  test('a bot another PC\'s Void Code marked as its own is accepted with a warning; its own mark or a hand-written text is not one', async t => {
    const h = await harness(t)
    bot.shortDescriptions.set('', 'Void Code · aktiv auf Büro-PC')
    const other = await h.api('POST', '/v1/telegram/token', { body: { token: bot.token } })
    assert.equal(other.status, 200, JSON.stringify(other.json))
    assert.deepEqual(other.json.usedBy, { pc: 'Büro-PC' })
    assert.equal(h.secrets.saved.length, 1, 'only a warning: the token is still stored')
    bot.shortDescriptions.set('', 'Void Code · active on WERKBANK')
    assert.equal((await h.api('POST', '/v1/telegram/token', { body: { token: bot.token } })).json.usedBy, null, 'this PC, any case')
    bot.shortDescriptions.set('', 'Mein kleiner Helfer')
    assert.equal((await h.api('POST', '/v1/telegram/token', { body: { token: bot.token } })).json.usedBy, null)
  })

  test('import from a file with a chat id: the old chat is asked, "Ja, das bin ich" pairs', async t => {
    const h = await harness(t)
    const file = path.join(h.home, 'telegram.local.json')
    fs.writeFileSync(file, JSON.stringify({ bot_token: bot.token, chat_id: OWNER }))
    // A message in the chat from before (it exists at Telegram, so the bot may write there).
    bot.pushMessage({ chatId: OWNER, fromId: OWNER, text: 'alt' })
    const r = await h.api('POST', '/v1/telegram/import-file', { body: { path: file } })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.equal(r.json.takeover.sent, true)
    assert.ok(!r.text.includes(bot.token))
    const ask = await until(() => cardsOfKind(CB.takeover)[0], { what: 'the takeover question' })
    // Someone else tapping it changes nothing.
    bot.pushCallback({ chatId: OWNER, fromId: STRANGER, messageId: ask.message_id, data: buttonOf(ask, d => d?.choice === 'yes').callback_data })
    await pause(400)
    assert.equal((await h.api('GET', '/v1/telegram/state')).json.owner, null)
    bot.pushCallback({ chatId: OWNER, fromId: OWNER, messageId: ask.message_id, data: buttonOf(ask, d => d?.choice === 'yes').callback_data })
    await until(async () => (await h.api('GET', '/v1/telegram/state')).json.owner, { what: 'the owner' })
    assert.equal((await h.api('GET', '/v1/telegram/state')).json.owner.via, 'import')
  })

  test('away: a question card goes out, a tap answers T3; at the PC nothing is sent', async t => {
    const q = questionProjection('q-1')
    const h = await harness(t, { paired: true, threads: [waitingThread('thread-1', { id: 'q-1', kind: 'user_input' })] })
    h.fake.setProjection('thread-1', q)
    assert.equal((await h.api('POST', '/v1/telegram/settings', { body: { quiet: { enabled: false } } })).status, 200)
    await h.turnOn()
    // At the PC: the question stays on the PC.
    await h.presence({ idleSec: 0, state: 'active' })
    await pause(800)
    assert.equal(cardsOfKind(CB.question).length, 0, 'nothing while the user sits at the PC')
    // Away: the card goes out.
    const r = await h.presence({ idleSec: 600, state: 'idle' })
    assert.equal(r.status, 200)
    const card = await until(() => cardsOfKind(CB.question)[0], { what: 'the question card', timeoutMs: 10_000 })
    assert.match(card.text, /alten Tokens/)
    const option = buttonOf(card, d => d?.kind === CB.question && /o1$/.test(d.choice))
    const tap = bot.pushCallback({ chatId: OWNER, fromId: OWNER, messageId: card.message_id, data: option.callback_data })
    const cmd = await until(() => h.fake.record.commands.find(c => c.type === 'runtime-request.respond'), { what: 'the answer at T3' })
    assert.equal(cmd.requestId, 'q-1')
    assert.deepEqual(cmd.answers, { q1: 'Ja, alle sofort' })
    await until(() => bot.callbackAnswer(tap.callback_query.id), { what: 'the tap answered' })
  })

  test('an approval: "ja" without a reply only brings the card back; the button approves', async t => {
    const h = await harness(t, { paired: true, threads: [waitingThread('thread-1', { id: 'a-1', kind: 'command' })] })
    h.fake.setProjection('thread-1', approvalProjection('a-1'))
    await h.api('POST', '/v1/telegram/settings', { body: { quiet: { enabled: false } } })
    await h.turnOn()
    await h.presence({ idleSec: 600 })
    const card = await until(() => cardsOfKind(CB.approval)[0], { what: 'the approval card', timeoutMs: 10_000 })
    const before = cardsOfKind(CB.approval).length
    bot.pushMessage({ chatId: OWNER, fromId: OWNER, text: 'ja' })
    await until(() => cardsOfKind(CB.approval).length > before, { what: 'the card shown again' })
    assert.equal(h.fake.record.commands.filter(c => c.type === 'runtime-request.respond').length, 0, 'a loose "ja" never approves')
    // The card shown again is the whole card, built from what the store kept: the command and an allow button.
    const again = cardsOfKind(CB.approval).at(-1)
    assert.match(again.text, /npm run db:migrate/)
    assert.ok(buttonOf(again, d => d?.choice === 'accept'), 'the card shown again can still approve')
    bot.pushCallback({ chatId: OWNER, fromId: OWNER, messageId: card.message_id, data: buttonOf(card, d => d?.choice === 'accept').callback_data })
    const cmd = await until(() => h.fake.record.commands.find(c => c.type === 'runtime-request.respond'), { what: 'the approval at T3' })
    assert.equal(cmd.decision, 'accept')
    assert.equal(cmd.requestId, 'a-1')
  })

  test('a request already open while pairing with the switch off gets its card once the switch goes on', async t => {
    const h = await harness(t, { paired: true, threads: [waitingThread('thread-1', { id: 'q-1', kind: 'user_input' })] })
    h.fake.setProjection('thread-1', questionProjection('q-1'))
    await h.api('POST', '/v1/telegram/settings', { body: { quiet: { enabled: false } } })
    // The watcher runs during the setup (T3 is connected for the pairing) and has seen the request already.
    await until(() => h.svc._store.listOpenRequests().some(r => r.t3_request_id === 'q-1'), { what: 'the request in the store', timeoutMs: 10_000 })
    await pause(300)
    assert.equal(cardsOfKind(CB.question).length, 0, 'nothing is sent while the switch is off')
    await h.turnOn()
    await h.presence({ idleSec: 600 })
    const card = await until(() => cardsOfKind(CB.question)[0], { what: 'the question card', timeoutMs: 10_000 })
    assert.match(card.text, /alten Tokens/)
  })

  test('two open questions and a plain text: a picker asks where it goes, nothing reaches T3 on a guess', async t => {
    const h = await harness(t, {
      paired: true,
      threads: [waitingThread('thread-1', { id: 'q-1', kind: 'user_input' }), waitingThread('thread-2', { id: 'q-2', kind: 'user_input' })],
    })
    h.fake.setProjection('thread-1', questionProjection('q-1'))
    h.fake.setProjection('thread-2', questionProjection('q-2'))
    await h.api('POST', '/v1/telegram/settings', { body: { quiet: { enabled: false } } })
    await h.turnOn()
    await h.presence({ idleSec: 600 })
    await until(() => cardsOfKind(CB.question).length >= 2, { what: 'two question cards', timeoutMs: 10_000 })
    bot.pushMessage({ chatId: OWNER, fromId: OWNER, text: 'Nur die inaktiven bitte' })
    await until(() => cardsOfKind(CB.picker).length, { what: 'the picker' })
    await pause(300)
    assert.deepEqual(h.fake.record.commands.filter(c => ['runtime-request.respond', 'message.dispatch'].includes(c.type)), [])
  })

  test('right after pairing, a free text offers the idle threads in the picker; a tap sends it as the user\'s own message', async t => {
    // Found in the packaged app: threads that never sent a card had no handle, so the picker offered only "Verwerfen".
    const h = await harness(t, {
      paired: true,
      threads: [sampleThread({ id: 'thread-1', title: 'Login-Refactor', status: 'idle' }), sampleThread({ id: 'thread-2', title: 'Archiviert', status: 'idle', archivedAt: iso(Date.now() - 1000) })],
    })
    await h.turnOn()
    await until(() => h.svc._engine.watcher?.thread('thread-1'), { what: 'the watcher knows the thread' })
    bot.pushMessage({ chatId: OWNER, fromId: OWNER, text: 'Bitte noch die Tests laufen lassen' })
    const pick = await until(() => cardsOfKind(CB.picker).at(-1), { what: 'the picker' })
    const buttons = (pick.reply_markup?.inline_keyboard ?? []).flat()
    const login = buttons.find(b => b.text.includes('Login-Refactor'))
    assert.ok(login, `the idle thread is offered: ${buttons.map(b => b.text).join(' | ')}`)
    assert.ok(!buttons.some(b => b.text.includes('Archiviert')), 'archived threads stay out')
    bot.pushCallback({ chatId: OWNER, fromId: OWNER, messageId: pick.message_id, data: login.callback_data })
    const cmd = await until(() => h.fake.record.commands.find(c => c.type === 'message.dispatch'), { what: 'the message at T3' })
    assert.equal(cmd.threadId, 'thread-1')
    assert.match(cmd.text, /Bitte noch die Tests laufen lassen$/)
    assert.equal(cmd.createdBy, 'user')
    assert.equal(cmd.creationSource, 'mobile')
  })

  test('a photo as a reply to the card is saved and the agent gets its path', async t => {
    const h = await harness(t, { paired: true, threads: [waitingThread('thread-1', { id: 'q-1', kind: 'user_input' })] })
    h.fake.setProjection('thread-1', questionProjection('q-1'))
    await h.api('POST', '/v1/telegram/settings', { body: { quiet: { enabled: false } } })
    await h.turnOn()
    await h.presence({ idleSec: 600 })
    const card = await until(() => cardsOfKind(CB.question)[0], { what: 'the question card', timeoutMs: 10_000 })
    const bytes = Buffer.from('JPEGDATA-'.repeat(50))
    bot.pushPhoto({ chatId: OWNER, fromId: OWNER, data: bytes, caption: 'So sieht es aus', replyTo: card.message_id })
    const cmd = await until(() => h.fake.record.commands.find(c => c.type === 'runtime-request.respond' || c.type === 'message.dispatch'), { what: 'the photo at T3', timeoutMs: 15_000 })
    const text = JSON.stringify(cmd)
    const inbox = path.join(h.dataDir, 'inbox')
    const saved = fs.readdirSync(inbox, { recursive: true }).map(f => path.join(inbox, f)).filter(f => fs.statSync(f).isFile())
    assert.equal(saved.length, 1)
    assert.deepEqual(fs.readFileSync(saved[0]), bytes)
    assert.ok(text.includes(JSON.stringify(saved[0]).slice(1, -1)), `the path is in the message: ${text}`)
  })

  /** A voice engine that hears what the test says (lib/voice.mjs is tested in telegram-voice). */
  function fakeVoice(heard) {
    const calls = { transcribe: [], speak: [] }
    return {
      calls,
      async transcribe(file, o) {
        calls.transcribe.push({ file, exists: fs.existsSync(file), bytes: fs.existsSync(file) ? fs.readFileSync(file) : null, ...o })
        return typeof heard === 'function' ? heard(file) : heard
      },
      async speak(text, o) {
        calls.speak.push({ text, ...o })
        return { ok: false, reason: 'no_voice' }
      },
      async status() {
        return { listen: { state: 'ready', model: 'parakeet' }, system: { supported: true, voices: [{ name: 'Microsoft Katja', lang: 'de-DE' }] }, t3: { models: [] } }
      },
      sweep() {},
    }
  }

  test('7.1: a voice note is heard: the transcript answers the card, the user sees it quietly if asked, the file is loaded once', async t => {
    const voice = fakeVoice({ ok: true, text: 'Nimm nur die inaktiven', seconds: 3 })
    const h = await harness(t, { paired: true, voice, threads: [waitingThread('thread-1', { id: 'q-1', kind: 'user_input' })] })
    h.fake.setProjection('thread-1', questionProjection('q-1'))
    // The echo is off by default (wish of the user); this test turns it on.
    await h.api('POST', '/v1/telegram/settings', { body: { quiet: { enabled: false }, voiceEcho: true } })
    await h.turnOn()
    await h.presence({ idleSec: 600 })
    const card = await until(() => cardsOfKind(CB.question)[0], { what: 'the question card', timeoutMs: 10_000 })
    const bytes = Buffer.from('OggS-voice-note-'.repeat(40))
    const update = bot.pushVoice({ chatId: OWNER, fromId: OWNER, data: bytes, duration: 3, replyTo: card.message_id })

    const cmd = await until(() => h.fake.record.commands.find(c => c.type === 'runtime-request.respond' || c.type === 'message.dispatch'), { what: 'the answer at T3', timeoutMs: 15_000 })
    assert.match(JSON.stringify(cmd), /Nimm nur die inaktiven/)
    assert.equal(voice.calls.transcribe.length, 1)
    assert.deepEqual(voice.calls.transcribe[0].bytes, bytes, 'T3 heard the downloaded note')
    assert.equal(voice.calls.transcribe[0].lang, 'de')
    const echo = await until(() => bot.callsOf('sendMessage').find(c => /Nimm nur die inaktiven/.test(c.params.text ?? '')), { what: 'the echo' })
    assert.equal(echo.params.disable_notification, true)
    assert.equal(echo.params.reply_parameters?.message_id, update.message.message_id, 'the echo answers the voice note')
    assert.match(echo.params.text, /🎙/)
    assert.equal(bot.callsOf('getFile').length, 1, 'loaded once: delivery moved the file')
    const inbox = path.join(h.dataDir, 'inbox')
    const saved = fs.readdirSync(inbox, { recursive: true }).map(f => path.join(inbox, f)).filter(f => fs.statSync(f).isFile())
    assert.equal(saved.length, 1)
    assert.notEqual(path.basename(path.dirname(saved[0])), 'voice', 'moved out of the listening folder into the thread\'s')
    assert.deepEqual(fs.readFileSync(saved[0]), bytes)
    assert.ok(!sentTexts().some(x => /Sprachnachricht gespeichert/.test(x)))
  })

  test('7.1: no speech model: the user is told how to get one, the thread gets the file; switched off: not even asked', async t => {
    const voice = fakeVoice({ ok: false, reason: 'no_model', seconds: 2 })
    const h = await harness(t, { paired: true, voice, threads: [sampleThread({ id: 'thread-1', title: 'Login-Refactor', status: 'idle' })] })
    await h.turnOn()
    await until(() => h.svc._engine.watcher?.thread('thread-1'), { what: 'the watcher knows the thread' })
    bot.pushVoice({ chatId: OWNER, fromId: OWNER, data: Buffer.from('OggS'.repeat(30)), duration: 2 })
    const told = await until(() => bot.callsOf('sendMessage').find(c => /Modell zur Spracherkennung/.test(c.params.text ?? '')), { what: 'the no-model notice' })
    assert.equal(told.params.disable_notification, true)
    const pick = await until(() => cardsOfKind(CB.picker).at(-1), { what: 'the picker' })
    const login = (pick.reply_markup?.inline_keyboard ?? []).flat().find(b => b.text.includes('Login-Refactor'))
    bot.pushCallback({ chatId: OWNER, fromId: OWNER, messageId: pick.message_id, data: login.callback_data })
    const cmd = await until(() => h.fake.record.commands.find(c => c.type === 'message.dispatch'), { what: 'the voice note at T3' })
    assert.match(cmd.text, /\[Sprachnachricht: .+, .+ – nicht transkribiert\]/)
    assert.ok(!sentTexts().some(x => /Sprachnachricht gespeichert/.test(x)), 'one notice, not two')

    // Transcribing switched off in the settings: T3 is not asked, the old notice says why there is no text.
    const set = await h.api('POST', '/v1/telegram/settings', { body: { voiceIn: false } })
    assert.equal(set.status, 200, JSON.stringify(set.json))
    assert.equal(set.json.settings.voiceIn, false)
    bot.pushVoice({ chatId: OWNER, fromId: OWNER, data: Buffer.from('OggS'.repeat(30)), duration: 2 })
    await until(() => cardsOfKind(CB.picker).length > 1 || sentTexts().some(x => /Sprachnachricht gespeichert/.test(x)), { what: 'the second voice note handled' })
    assert.equal(voice.calls.transcribe.length, 1, 'switched off: not transcribed')
  })

  test('7.2: the answer to a voice note comes back as a voice message, after the text, as a quiet reply', async t => {
    const voice = fakeVoice({ ok: true, text: 'Lass bitte die Tests laufen', seconds: 2 })
    let spokenFile = null
    voice.speak = async (text, o) => {
      voice.calls.speak.push({ text, ...o })
      spokenFile = path.join(h.dataDir, 'voice', 'answer-test.ogg')
      fs.mkdirSync(path.dirname(spokenFile), { recursive: true })
      fs.writeFileSync(spokenFile, Buffer.from('OggS-spoken-answer-'.repeat(20)))
      return { ok: true, file: spokenFile, mime: 'audio/ogg', filename: 'answer.ogg', seconds: 2, text }
    }
    const h = await harness(t, { paired: true, voice, threads: [sampleThread({ id: 'thread-1', title: 'Login-Refactor', status: 'idle' })] })
    await h.api('POST', '/v1/telegram/settings', { body: { quiet: { enabled: false } } })
    await h.turnOn()
    await h.presence({ idleSec: 600 })
    await until(() => h.svc._engine.watcher?.thread('thread-1'), { what: 'the watcher knows the thread' })
    const note = bot.pushVoice({ chatId: OWNER, fromId: OWNER, data: Buffer.from('OggS'.repeat(30)), duration: 2 })
    const pick = await until(() => cardsOfKind(CB.picker).at(-1), { what: 'the picker' })
    const login = (pick.reply_markup?.inline_keyboard ?? []).flat().find(b => b.text.includes('Login-Refactor'))
    bot.pushCallback({ chatId: OWNER, fromId: OWNER, messageId: pick.message_id, data: login.callback_data })
    await until(() => h.fake.record.commands.find(c => c.type === 'message.dispatch'), { what: 'the voice note at T3' })
    const said = iso(Date.now())
    h.fake.updateThread(sampleThread({ id: 'thread-1', title: 'Login-Refactor', status: 'running', latestRunId: 'run-1', activeRunId: 'run-1', activityRunStartedAt: said, latestUserMessageAt: said }))
    await until(() => h.svc._engine.watcher.thread('thread-1')?.status === 'running', { what: 'the watcher sees the run' })
    h.fake.setProjection('thread-1', { messages: [{ id: 'msg-a', role: 'assistant', runId: 'run-1', text: 'Erledigt: **alle 38 Tests** sind grün.', createdAt: iso(Date.now()) }] })
    h.fake.updateThread(sampleThread({ id: 'thread-1', title: 'Login-Refactor', status: 'completed', latestRunId: 'run-1', activeRunId: null, latestRunCompletedAt: iso(Date.now()), latestUserMessageAt: said }))
    const sent = await until(() => bot.callsOf('sendVoice')[0], { what: 'the spoken answer', timeoutMs: 10_000 })
    assert.match(voice.calls.speak[0].text, /alle 38 Tests/)
    assert.equal(sent.params.disable_notification, true)
    assert.equal(sent.params.reply_parameters?.message_id, note.message.message_id, 'a reply to what the user said')
    assert.deepEqual(sent.files.voice.data, fs.readFileSync(spokenFile))
    assert.equal(sent.files.voice.contentType, 'audio/ogg')
    // The done card (an image card with the text as its caption, C1) goes out first.
    assert.ok(!bot.callsOf('sendMessage').some(c => /🎙/.test(c.params.text ?? '')), 'no echo of the transcript by default')
    const textCard = bot.calls.findIndex(c => ['sendMessage', 'sendPhoto'].includes(c.method) && /38 Tests/.test(c.params.text ?? c.params.caption ?? ''))
    assert.ok(textCard >= 0 && textCard < bot.calls.indexOf(sent), 'the text comes first, the voice after it')
  })

  test('a cleared chat gets its pinned line back by itself, and /start brings it back at once', async t => {
    const h = await harness(t, { paired: true, pinTiming: { settleMs: 50, everyMs: 100, checkEveryMs: 100, sendStaleMs: 300 } })
    await h.turnOn()
    const first = await until(() => bot.callsOf('pinChatMessage').at(-1), { what: 'the pinned line' })
    const firstId = first.params.message_id
    // The user clears the chat: the line and its pin are gone, and Telegram tells the bot nothing.
    bot.clearChat(OWNER)
    const again = await until(() => bot.callsOf('pinChatMessage').find(c => c.params.message_id !== firstId), { what: 'the line pinned again', timeoutMs: 10_000 })
    assert.equal(again.params.disable_notification, true)
    assert.ok(bot.callsOf('getChat').length > 0, 'it asked Telegram what is pinned')
    // /start: a fresh line at once; the old one goes.
    bot.pushMessage({ chatId: OWNER, fromId: OWNER, text: '/start' })
    const third = await until(() => bot.callsOf('pinChatMessage').find(c => ![firstId, again.params.message_id].includes(c.params.message_id)), { what: 'the line after /start' })
    assert.ok(third)
    await until(() => bot.callsOf('deleteMessage').some(c => c.params.message_id === again.params.message_id), { what: 'the old line removed' })
  })

  test('voice/status tells the panel what works on this PC; voice settings are checked', async t => {
    const h = await harness(t, { paired: true, voice: fakeVoice({ ok: false, reason: 'failed' }) })
    const st = await h.api('POST', '/v1/telegram/voice/status', { body: {} })
    assert.equal(st.status, 200, JSON.stringify(st.json))
    assert.deepEqual(st.json.listen, { state: 'ready', model: 'parakeet' })
    assert.equal(st.json.system.voices[0].name, 'Microsoft Katja')
    const before = (await h.api('GET', '/v1/telegram/state')).json?.settings
    assert.deepEqual([before?.voiceEcho, before?.voiceSpeed], [false, 1.1], 'defaults: no echo, a touch faster')
    const good = await h.api('POST', '/v1/telegram/settings', { body: { voiceEcho: true, voiceReplies: 'always', voiceEngine: 't3', voiceModel: 'qwen3-tts', voiceName: 'Serena', voiceSpeed: 1.25 } })
    assert.equal(good.status, 200, JSON.stringify(good.json))
    assert.deepEqual(['voiceEcho', 'voiceReplies', 'voiceEngine', 'voiceModel', 'voiceName', 'voiceSpeed'].map(k => good.json.settings[k]), [true, 'always', 't3', 'qwen3-tts', 'Serena', 1.25])
    for (const bad of [{ voiceReplies: 'loud' }, { voiceEngine: 'cloud' }, { voiceSpeed: 3 }, { voiceIn: 'yes' }, { voiceEcho: 1 }, { voiceName: 'x'.repeat(500) }]) {
      const r = await h.api('POST', '/v1/telegram/settings', { body: bad })
      assert.equal(r.status, 400, `refused: ${JSON.stringify(bad)} → ${r.status} ${JSON.stringify(r.json)}`)
    }
  })

  test('strangers get no answer; the owner hears once; groups are left', async t => {
    const h = await harness(t, { paired: true, on: true })
    const before = bot.sent(STRANGER).length
    bot.pushMessage({ chatId: STRANGER, fromId: STRANGER, text: 'hallo bot' })
    bot.pushMessage({ chatId: STRANGER, fromId: STRANGER, text: 'hallo nochmal' })
    await until(() => sentTexts().some(s => /User666/.test(s)), { what: 'the notice to the owner' })
    await pause(300)
    assert.equal(bot.sent(STRANGER).length, before, 'the stranger got nothing')
    assert.equal(sentTexts().filter(s => /User666/.test(s)).length, 1, 'one notice, not one per message')
    bot.pushMessage({ chatId: -100123, fromId: OWNER, chatType: 'group', text: 'hi' })
    await until(() => bot.callsOf('leaveChat').some(c => c.params.chat_id === -100123), { what: 'leaving the group' })
  })

  test('/hilfe and /help answer in their language; a message while switched off goes nowhere', async t => {
    const h = await harness(t, { paired: true, on: true })
    const n = bot.sent(OWNER).length
    bot.pushMessage({ chatId: OWNER, fromId: OWNER, text: '/hilfe' })
    await until(() => bot.sent(OWNER).length > n, { what: 'the German help' })
    bot.pushMessage({ chatId: OWNER, fromId: OWNER, text: '/help' })
    await until(() => bot.sent(OWNER).length > n + 1, { what: 'the English help' })
    const [de, en] = bot.sent(OWNER).slice(n).map(m => m.text)
    assert.notEqual(de, en)
    await h.turnOff()
    assert.match(sentTexts().at(-1), /ausgeschaltet/)
    assert.equal(bot.sent(OWNER).at(-1).disable_notification, true, 'the off line is silent')
    assert.equal(h.svc.state().connection.state, 'off')
    const calls = bot.callsOf('getUpdates').length
    await pause(600)
    assert.equal(bot.callsOf('getUpdates').length, calls, 'no polling while off')
  })

  test('quit from presence.cjs: a silent offline line and the short description, within the budget; back again after a restart', async t => {
    const { home, fake, services } = await sharedHome(t)
    const secrets = memorySecrets()
    const h = services.add(await harness(t, { paired: true, on: true, home, fakeT3: fake, secrets, keep: true }))
    await until(() => h.svc._engine.notifying, { what: 'notifying' })
    const started = Date.now()
    const r = await h.presence({ event: 'quit' })
    assert.equal(r.status, 200)
    assert.ok(Date.now() - started < 2000, 'inside presence.cjs budget')
    const line = await until(() => bot.sent(OWNER).find(m => /beendet/.test(m.text ?? '')), { what: 'the offline line' })
    assert.equal(line.disable_notification, true)
    await until(() => bot.callsOf('setMyShortDescription').some(c => /nicht aktiv/.test(c.params.short_description)), { what: 'the inactive short description' })
    await h.close()
    // Next start: "Wieder da" once the first round is done.
    const h2 = services.add(await harness(t, { home, fakeT3: fake, secrets, keep: true }))
    await h2.turnOn()
    await until(() => bot.sent(OWNER).some(m => /Wieder da/.test(m.text ?? '')), { what: 'the back-again line', timeoutMs: 10_000 })
  })

  test('/threads and /status say what finished today; the overview turns into "Offline seit", as picture and as text', async t => {
    const at = iso(Date.now())
    const threads = [
      sampleThread({ id: 'thread-1', title: 'Läuft gerade', status: 'running', latestRunId: 'run-1', activeRunId: 'run-1' }),
      sampleThread({ id: 'thread-2', title: 'Heute', status: 'completed', latestRunCompletedAt: at }),
      sampleThread({ id: 'thread-3', title: 'Fehler', status: 'failed', latestRunCompletedAt: at }),
      sampleThread({ id: 'thread-4', title: 'Alt', status: 'completed', latestRunCompletedAt: iso(Date.now() - 3 * 86_400_000) }),
    ]
    const drawn = createImageRenderer().available()
    for (const imageCards of [true, false]) {
      const h = await harness(t, { paired: true, threads })
      h.fake.setProjection('thread-1', { runs: [{ id: 'run-1', ordinal: 1 }], plans: [{ kind: 'todo_list', runId: 'run-1', steps: [{ id: 'a', text: 'Eins', status: 'completed' }, { id: 'b', text: 'Zwei', status: 'running' }] }] })
      h.fake.setConfig({ providers: [{ instanceId: 'codex', driver: 'codex', enabled: true, installed: true, models: [], usageLimits: { checkedAt: at, windows: [{ id: 'primary', kind: 'session', label: 'Session', usedPercent: 12, windowDurationMins: 300, resetsAt: iso(Date.now() + 3_600_000) }] } }] })
      await h.api('POST', '/v1/telegram/settings', { body: { imageCards, quiet: { enabled: true, from: '00:00', to: '23:59' } } })
      await h.turnOn()
      await until(() => h.svc._engine.watcher?.threads().length === threads.length, { what: 'the threads from T3' })
      const ask = async text => {
        const n = bot.sent(OWNER).length
        bot.pushMessage({ chatId: OWNER, fromId: OWNER, text })
        return until(() => bot.sent(OWNER).slice(n).find(m => /^<b>(1 arbeitet|Verbunden)/.test(m.text ?? '')), { what: text })
      }
      const list = await ask('/threads')
      const pictured = imageCards && drawn
      assert.equal(list.method, pictured ? 'sendPhoto' : 'sendMessage')
      // A form field has its line breaks as CRLF; Telegram drops the CR.
      assert.equal(list.text.replaceAll('\r', ''), '<b>1 arbeitet</b>\nHeute fertig: 1 · Ruhezeit bis 23:59')
      assert.match(list.reply_markup.inline_keyboard[0][0].text, pictured ? /^\S+ Läuft gerade$/ : /^\S+ Läuft gerade · 1 von 2 fertig$/)
      const status = await ask('/status')
      assert.equal(status.method, pictured ? 'sendPhoto' : 'sendMessage')
      assert.match(status.text.replaceAll('\r', ''), pictured ? /^<b>Verbunden<\/b>.*\n1 arbeitet · 1 heute fertig\nRuhezeit bis 23:59$/ : /\nRuhezeit bis 23:59\nCodex: 5 Std\. 12 % \(neu .+\)$/)
      await h.presence({ event: 'quit' })
      const off = await until(() => bot.sent(OWNER).find(m => m.message_id === list.message_id && /Offline seit \d\d:\d\d/.test(m.text)), { what: 'the offline overview' })
      assert.equal(off.reply_markup, null)
      await h.close()
    }
  })

  test('a finished run: its numbers from T3 as a picture; refused by Telegram or on quitting, all of it as a text', async t => {
    const h = await harness(t, { paired: true, threads: [sampleThread({ id: 'thread-1', title: 'Login-Refactor', status: 'idle' })] })
    await h.api('POST', '/v1/telegram/settings', { body: { quiet: { enabled: false }, mode: 'always' } })
    const checkedAt = iso(Date.now())
    h.fake.setConfig({ providers: [{ instanceId: 'claudeAgent', driver: 'claudeAgent', enabled: true, installed: true, models: [], usageLimits: { checkedAt, windows: [
      { id: 'five_hour', kind: 'session', label: 'Session', usedPercent: 62, windowDurationMins: 300, resetsAt: iso(Date.now() + 3_600_000) },
      { id: 'seven_day', kind: 'weekly', label: 'Weekly', usedPercent: 84, windowDurationMins: 10_080, resetsAt: iso(Date.now() + 2 * 86_400_000) },
    ] } }] })
    await h.turnOn()
    await h.presence({ idleSec: 600 })
    await until(() => h.svc._engine.watcher?.thread('thread-1'), { what: 'the watcher knows the thread' })
    const finish = async (runId, checkpointId) => {
      const from = Date.now() - 12 * 60_000
      h.fake.updateThread(sampleThread({ id: 'thread-1', title: 'Login-Refactor', status: 'running', latestRunId: runId, activeRunId: runId, activityRunStartedAt: iso(from) }))
      await until(() => h.svc._engine.watcher.thread('thread-1')?.runId === runId, { what: 'the run' })
      h.fake.setProjection('thread-1', {
        thread: { id: 'thread-1', activeProviderThreadId: 'p' }, providerThreads: [{ id: 'p', contextUsage: { usedTokens: 82_000, maxTokens: 200_000 } }],
        runs: [{ id: runId, ordinal: 1, status: 'completed', checkpointId }],
        checkpoints: [{ id: 'cp', scopeId: 's', runId, ordinalWithinScope: 1, status: 'ready', files: ['a.ts', 'b.ts', 'c.ts'].map(p => ({ path: p, additions: 4, deletions: 1 })) }],
        messages: [{ id: `msg-${runId}`, role: 'assistant', runId, text: `Antwort ${runId}.`, createdAt: iso(Date.now()) }],
      })
      h.fake.updateThread(sampleThread({ id: 'thread-1', title: 'Login-Refactor', status: 'completed', latestRunId: runId, activeRunId: null, latestRunCompletedAt: iso(Date.now()) }))
    }
    const said = (method, runId) => bot.callsOf(method).find(c => (c.params.text ?? c.params.caption ?? '').includes(`Antwort ${runId}`))
    const whole = /^✅ <b>Login-Refactor<\/b>\nAntwort run-\d\.\n3 Dateien geändert \(\+12 −3\)\n\d\d:\d\d bis \d\d:\d\d · Kontext 41 % · 5 Std\. 62 %\nWochenlimit 84 %, neu \S+ \d\d:\d\d\n\n🟠 Claude/
    const drawn = createImageRenderer().available()

    await finish('run-1', 'cp')
    if (drawn) {
      const photo = await until(() => said('sendPhoto', 'run-1'), { what: 'the picture', timeoutMs: 15_000 })
      // A form field has its line breaks as CRLF; Telegram drops the CR.
      assert.match(photo.params.caption.replaceAll('\r', ''), /^✅ <b>Login-Refactor<\/b>\nAntwort run-1\.\n\n🟠 Claude/)
      assert.equal(photo.files.photo.contentType, 'image/png')
      assert.equal(said('sendMessage', 'run-1'), undefined)
      bot.failNext('sendPhoto', 400, 'Bad Request: IMAGE_PROCESS_FAILED')
      await finish('run-2', 'cp')
    }
    const run = drawn ? 'run-2' : 'run-1'
    assert.match((await until(() => said('sendMessage', run), { what: 'the text instead', timeoutMs: 15_000 })).params.text, whole)

    // The PC goes while T3 still counts: the card does not wait for the files any longer.
    await finish('run-3', null)
    await until(() => h.svc._engine.notifier.pending(), { what: 'the card waiting for its files' })
    assert.equal(said('sendMessage', 'run-3'), undefined)
    await h.presence({ event: 'quit' })
    const last = await until(() => said('sendMessage', 'run-3'), { what: 'the card on quitting', timeoutMs: 1_500 })
    assert.doesNotMatch(last.params.text, /Datei/)
  })

  test('text that stays on the PC also stays there when /threads shows the card again, and "Ganze Antwort" follows it too', async t => {
    const h = await harness(t, { paired: true, threads: [{ ...waitingThread('thread-1', { id: 'a-1', kind: 'command' }), runtimeMode: 'full-access' }] })
    h.fake.setProjection('thread-1', approvalProjection('a-1'))
    await h.api('POST', '/v1/telegram/settings', { body: { quiet: { enabled: false }, imageCards: false, detail: 'hint' } })
    await h.turnOn()
    await h.presence({ idleSec: 600 })
    await until(() => cardsOfKind(CB.approval)[0], { what: 'the approval card', timeoutMs: 10_000 })
    // The pinned line has an overview button too: ⇄ Wechseln.
    const isThread = d => d?.kind === CB.overview && /^h/.test(d.choice)
    bot.pushMessage({ chatId: OWNER, fromId: OWNER, text: '/threads' })
    const list = await until(() => bot.sent(OWNER).find(m => buttonOf(m, isThread)), { what: 'the overview' })
    const tapThread = () => {
      const n = cardsOfKind(CB.approval).length
      bot.pushCallback({ chatId: OWNER, fromId: OWNER, messageId: list.message_id, data: buttonOf(list, isThread).callback_data })
      return until(() => cardsOfKind(CB.approval)[n], { what: 'the card shown again' })
    }
    const hint = await tapThread()
    assert.match(hint.text, /am PC entscheiden/)
    assert.ok(!sentTexts().some(s => /db:migrate/.test(s)), 'the command never left the PC')
    await h.api('POST', '/v1/telegram/settings', { body: { detail: 'full' } })
    const full = await tapThread()
    assert.match(full.text, /db:migrate/)
    assert.match(full.text, /Vollzugriff/, 'the warning is on every card, not only the first')
    // The whole answer reads the same setting.
    h.fake.setProjection('thread-1', { messages: [{ id: 'msg-a', role: 'assistant', runId: 'run-1', text: 'Die ganze Antwort', createdAt: iso(Date.now()) }] })
    bot.pushCallback({ chatId: OWNER, fromId: OWNER, messageId: full.message_id, data: `v1|${CB.finished}|${h.svc._store.getThreadLink('thread-1').handle}|full` })
    await until(() => sentTexts().some(s => /Die ganze Antwort/.test(s)), { what: 'the whole answer' })
  })

  test('a crash between saving an update and handling it: handled exactly once after the restart', async t => {
    const { home, fake, services } = await sharedHome(t)
    fake.setSnapshot({ threads: [waitingThread('thread-1', { id: 'a-1', kind: 'command' })], projects: [sampleProject()] })
    fake.setProjection('thread-1', approvalProjection('a-1'))
    const secrets = memorySecrets()
    const h = services.add(await harness(t, { paired: true, home, fakeT3: fake, secrets, keep: true }))
    await h.api('POST', '/v1/telegram/settings', { body: { quiet: { enabled: false } } })
    await h.turnOn()
    await h.presence({ idleSec: 600 })
    const card = await until(() => cardsOfKind(CB.approval)[0], { what: 'the approval card', timeoutMs: 10_000 })
    await h.close()
    // While Void Code is gone the tap arrives; the store saved it ('new'), but Telegram never saw the offset move.
    const tap = bot.pushCallback({ chatId: OWNER, fromId: OWNER, messageId: card.message_id, data: buttonOf(card, d => d?.choice === 'accept').callback_data })
    const store = openStore(path.join(h.dataDir, 'state.sqlite'))
    store.saveUpdates([tap])
    store.setOffset(tap.update_id, { force: true })
    store.close()
    const dispatchesBefore = fake.record.dispatches.length
    const h2 = services.add(await harness(t, { home, fakeT3: fake, secrets, keep: true, switchedOn: true }))
    await h2.turnOn()
    await until(() => fake.record.commands.some(c => c.type === 'runtime-request.respond'), { what: 'the approval', timeoutMs: 10_000 })
    await until(() => bot.confirmedUpTo >= tap.update_id + 1 || !bot.pendingUpdates().some(u => u.update_id === tap.update_id), { what: 'Telegram acknowledged' })
    await pause(500)
    const responds = fake.record.dispatches.slice(dispatchesBefore).filter(d => JSON.stringify(d).includes('runtime-request.respond'))
    assert.equal(responds.length, 1, 'exactly one dispatch')
  })

  test('quitting while a card is on its way: the request still learns its card message, so a tap on it works later', async t => {
    const { home, fake, services } = await sharedHome(t)
    fake.setSnapshot({ threads: [waitingThread('thread-1', { id: 'a-1', kind: 'command' })], projects: [sampleProject()] })
    fake.setProjection('thread-1', approvalProjection('a-1'))
    const h = services.add(await harness(t, { paired: true, home, fakeT3: fake, keep: true }))
    await h.api('POST', '/v1/telegram/settings', { body: { quiet: { enabled: false } } })
    // Telegram takes the card at once but answers late: the service stops in between (the notifier goes first).
    bot.inject({ method: 'sendMessage', match: p => JSON.stringify(p.reply_markup ?? null).includes('callback_data'), delayResponseMs: 600 })
    await h.turnOn()
    await h.presence({ idleSec: 600 })
    const card = await until(() => cardsOfKind(CB.approval)[0], { what: 'the approval card', timeoutMs: 10_000 })
    await h.close()
    const store = openStore(path.join(h.dataDir, 'state.sqlite'))
    t.after(() => store.close())
    const req = store.listRequests({}).find(r => r.t3_request_id === 'a-1')
    assert.equal(req.card_message_id, card.message_id)
    assert.equal(req.state, 'open')
  })

  test('a plan that went on after its card: a tap on the old card implements nothing, the plan comes back as it is now', async t => {
    const plan = markdown => ({ plans: [{ kind: 'proposed_plan', id: 'plan-1', threadId: 'thread-1', runId: 'run-1', status: 'active', markdown }] })
    const h = await harness(t, { paired: true, threads: [sampleThread({ id: 'thread-1', title: 'Thread thread-1', hasActionableProposedPlan: true })] })
    h.fake.setProjection('thread-1', plan('1. Backup anlegen'))
    await h.api('POST', '/v1/telegram/settings', { body: { quiet: { enabled: false } } })
    await h.turnOn()
    await h.presence({ idleSec: 600 })
    const card = await until(() => cardsOfKind(CB.plan)[0], { what: 'the plan card', timeoutMs: 10_000 })
    const accept = msg => bot.pushCallback({ chatId: OWNER, fromId: OWNER, messageId: msg.message_id, data: buttonOf(msg, d => /^accept/.test(d?.choice)).callback_data })
    // T3 writes on under the same plan id and tells nobody.
    h.fake.setProjection('thread-1', plan('1. Backup anlegen\n2. Tabelle sessions löschen'))
    const old = accept(card)
    const again = await until(() => cardsOfKind(CB.plan).find(m => m.message_id !== card.message_id), { what: 'the plan as it is now' })
    assert.match(again.text, /Nichts freigegeben[^]*Tabelle sessions löschen/)
    assert.match((await until(() => bot.callbackAnswer(old.callback_query.id), { what: 'the old tap answered' })).text, /hat sich geändert/)
    assert.deepEqual(h.fake.record.commands.filter(c => c.type === 'message.dispatch' || /interaction-mode/.test(c.type)), [], 'nothing was implemented')
    accept(again)
    const sent = await until(() => h.fake.record.commands.find(c => c.sourcePlanRef), { what: 'the plan implemented at T3' })
    assert.equal(sent.sourcePlanRef.planId, 'plan-1')
  })

  test('a test copy never polls the real bot; a fake Bot API on this machine is allowed', () => {
    assert.equal(pollingAllowed({}), true)
    assert.equal(pollingAllowed({ VOID_PORT_BASE: '31000' }), false)
    assert.equal(pollingAllowed({ VOID_PORT_BASE: '31000', VOID_TELEGRAM_BASE_URL: 'https://api.telegram.org' }), false)
    assert.equal(pollingAllowed({ VOID_PORT_BASE: '31000', VOID_TELEGRAM_BASE_URL: 'http://127.0.0.1:4000' }), true)
    assert.equal(pollingAllowed({ VOID_PORT_BASE: '31000', VOID_TELEGRAM_BASE_URL: 'http://evil.example' }), false)
  })

  test('as a test copy with a token: no getUpdates at all, the panel says why', async t => {
    const h = await harness(t, { env: { VOID_PORT_BASE: '31000' }, secrets: memorySecrets({ botToken: bot.token, installSecret: 'a'.repeat(64) }) })
    await pause(600)
    assert.equal(bot.callsOf('getUpdates').length, 0)
    assert.equal((await h.api('GET', '/v1/telegram/state')).json.connection.state, 'test_copy')
    assert.equal((await h.api('POST', '/v1/telegram/pairing/start', { body: {} })).status, 409)
  })

  test('a passing DPAPI failure is tried again and never says "enter the token again"; a final one does', async t => {
    const secrets = memorySecrets({ botToken: bot.token, installSecret: 'd'.repeat(64) })
    const load = secrets.load
    let failures = 1
    secrets.load = async function () {
      if (failures-- > 0) throw Object.assign(new Error('PowerShell took too long'), { code: 'timeout' })
      return load.call(this)
    }
    const h = await harness(t, { secrets })
    await until(() => h.lines.some(l => l.includes('could not be read (timeout); trying again later')), { what: 'the failed first load' })
    const s1 = (await h.api('GET', '/v1/telegram/state')).json
    assert.equal(s1.configured, false)
    assert.equal(s1.secretsError, null)
    assert.notEqual(s1.connection.state, 'secret_error')
    assert.equal((await h.api('POST', '/v1/telegram/retry', { body: {} })).status, 200)
    const s2 = (await h.api('GET', '/v1/telegram/state')).json
    assert.equal(s2.configured, true)
    assert.equal(s2.token, `${bot.token.split(':')[0]}:••••`)

    const broken = memorySecrets()
    broken.load = async () => {
      throw Object.assign(new Error('another account'), { code: 'decrypt_failed' })
    }
    const h2 = await harness(t, { secrets: broken })
    const s3 = await until(async () => {
      const s = (await h2.api('GET', '/v1/telegram/state')).json
      return s.secretsError ? s : null
    }, { what: 'the final secret error' })
    assert.equal(s3.secretsError, 'decrypt_failed')
    assert.equal(s3.connection.state, 'secret_error')
  })

  test('as a test copy fed the user\'s token: no route reaches a Bot API, and nothing renames the bot', async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'void-tg-svc-'))
    const calls = []
    const spy = async (url, ...rest) => {
      calls.push(String(url))
      throw new Error('a test copy must not fetch')
    }
    const svc = createTelegramService({
      dataDir: path.join(home, 'd'), t3Home: home, env: { VOID_PORT_BASE: '31000' }, fetch: spy,
      secrets: memorySecrets({ botToken: bot.token, installSecret: 'c'.repeat(64) }), enabled: () => true, logSink: () => {},
      createT3: () => assert.fail('a test copy without an owner starts no T3 client'),
    })
    t.after(async () => {
      await svc.stop()
      fs.rmSync(home, { recursive: true, force: true })
    })
    assert.equal(await svc.listen(0), 'active')
    const file = path.join(home, 'telegram.local.json')
    fs.writeFileSync(file, JSON.stringify({ bot_token: bot.token, chat_id: OWNER }))
    const routes = [
      ['token', { token: bot.token }], ['import-file', { path: file }], ['pairing/start', {}], ['setup-bot', {}],
      ['webhook/delete', {}], ['test-message', {}], ['retry', {}],
    ]
    for (const [route, body] of routes) {
      const r = await request(svc.port, 'POST', `/v1/telegram/${route}`, { body })
      assert.equal(r.status, 409, route)
      assert.equal(r.json.error, 'test_copy', route)
    }
    assert.equal((await svc.setupBot()).error, 'test_copy')
    const view = await svc.checkState()
    assert.equal(view.connection.state, 'test_copy')
    assert.equal(view.verified.error, 'test_copy')
    assert.deepEqual(calls, [])
  })

  test('the port is taken: standby, no polling, the port is tried again', async t => {
    const blocker = http.createServer()
    await new Promise(resolve => blocker.listen(0, '127.0.0.1', resolve))
    const port = blocker.address().port
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'void-tg-svc-'))
    const svc = createTelegramService({ dataDir: path.join(home, 'd'), t3Home: home, env: { VOID_TELEGRAM_BASE_URL: bot.baseUrl }, secrets: memorySecrets({ botToken: bot.token, installSecret: 'b'.repeat(64) }), enabled: () => true, timing: { standbyRetryMs: 100 }, logSink: () => {} })
    t.after(async () => {
      await svc.stop()
      blocker.close()
      try {
        fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      } catch {}
    })
    bot.reset()
    assert.equal(await svc.listen(port), 'standby')
    assert.equal(fs.existsSync(path.join(home, 'd', 'token')), false, 'a standby instance writes no presence token')
    await pause(300)
    assert.equal(bot.callsOf('getUpdates').length, 0)
    await new Promise(resolve => blocker.close(resolve))
    await until(() => svc.role === 'active', { what: 'taking the port over' })
    assert.equal(svc.port, port)
  })

  test('HTTP: loopback Host only, Void Code\'s window only, presence only with the token of this start', async t => {
    const h = await harness(t)
    assert.equal((await h.api('GET', '/v1/telegram/state', { headers: { Host: 'evil.example' } })).status, 403)
    assert.equal((await h.api('GET', '/v1/telegram/state', { headers: { Origin: 'https://evil.example' } })).status, 403)
    const ok = await h.api('GET', '/v1/telegram/state', { headers: { Origin: 't3code://app' } })
    assert.equal(ok.status, 200)
    assert.equal(ok.headers['access-control-allow-origin'], 't3code://app')
    assert.equal(ok.headers['cache-control'], 'no-store')
    assert.equal((await h.api('OPTIONS', '/v1/telegram/token', { headers: { Origin: 't3code://app' } })).status, 204)
    // Any page on a local dev server (an agent's preview) is not the window: it could rebind the bot's owner.
    assert.equal((await h.api('OPTIONS', '/v1/telegram/token', { headers: { Origin: 'http://127.0.0.1:5733' } })).status, 403)
    assert.equal((await h.api('POST', '/v1/telegram/pairing/start', { body: {}, headers: { Origin: 'http://localhost:5173' } })).status, 403)
    // A request target WHATWG URL cannot parse is a 400, not a crash of T3's server; the service answers afterwards.
    const raw = await new Promise((resolve, reject) => {
      const sock = net.connect(h.port, '127.0.0.1', () => sock.end('GET http://[/ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n'))
      let text = ''
      sock.setEncoding('utf8')
      sock.on('data', c => (text += c))
      sock.on('end', () => resolve(text))
      sock.on('error', reject)
    })
    assert.match(raw, /^HTTP\/1\.1 400/)
    assert.equal((await h.api('GET', '/v1/telegram/state')).status, 200)
    assert.equal((await h.api('POST', '/v1/telegram/settings', { body: '{not json' })).status, 400)
    assert.equal((await h.api('POST', '/v1/telegram/settings', { body: { mode: 'sometimes' } })).status, 400)
    assert.equal((await h.api('POST', '/v1/telegram/settings', { body: { color: 'red' } })).json.error, 'unknown_setting')
    assert.equal((await request(h.port, 'POST', '/v1/telegram/presence', { body: { idleSec: 1 } })).status, 401)
    assert.equal((await request(h.port, 'POST', '/v1/telegram/presence', { body: { idleSec: 1 }, headers: { 'x-void-token': 'x'.repeat(48) } })).status, 401)
    assert.equal((await request(h.port, 'POST', '/v1/telegram/presence', { body: { idleSec: 1 }, headers: { 'x-void-token': h.svc.presenceToken, Origin: 't3code://app' } })).status, 403)
    assert.equal((await h.presence({ idleSec: 1 })).status, 200)
    assert.equal(fs.readFileSync(path.join(h.dataDir, 'token'), 'utf8'), h.svc.presenceToken)
    // Settings persist in config.json.
    assert.equal((await h.api('POST', '/v1/telegram/settings', { body: { mode: 'always', quiet: { from: '23:00' } } })).status, 200)
    const config = JSON.parse(fs.readFileSync(path.join(h.dataDir, 'config.json'), 'utf8'))
    assert.equal(config.settings.mode, 'always')
    assert.equal(config.settings.quiet.from, '23:00')
  })
})

describe('service helpers', () => {
  test('settings are validated, not silently dropped', () => {
    assert.deepEqual(validateSettings({ mode: 'followed', keepAwake: false }), { settings: { mode: 'followed', keepAwake: false } })
    assert.equal(validateSettings({ quiet: { from: '25:00' } }).error, 'bad_value')
    assert.equal(validateSettings({ quiet: { sound: true } }).error, 'unknown_setting')
    assert.equal(validateSettings({ lang: 'fr' }).error, 'bad_value')
    assert.equal(validateSettings({ timeZone: 'Mars/Olympus' }).error, 'bad_value')
    assert.equal(validateSettings([]).error, 'body')
  })

  test('media file names cannot escape the inbox folder', () => {
    const at = Date.UTC(2026, 11, 9, 10, 0, 0)
    assert.equal(mediaFileName({ type: 'photo' }, 12, at), '20261209-100000-12-photo.jpg')
    assert.equal(mediaFileName({ type: 'voice' }, 3, at), '20261209-100000-3-voice.oga')
    const evil = mediaFileName({ type: 'document', file_name: '..\\..\\Windows\\system32\\evil.exe' }, 1, at)
    assert.ok(!/[\\/]/.test(evil), evil)
    assert.ok(!evil.includes('..'), evil)
    assert.match(mediaFileName({ type: 'document', file_name: 'CON.txt' }, 1, at), /-_CON\.txt$/)
    assert.ok(mediaFileName({ type: 'document', file_name: `${'a'.repeat(300)}.pdf` }, 1, at).length < 110)
  })

  test('only Void Code\'s own "active on <PC>" mark names a PC', () => {
    assert.equal(activeOnPc('Void Code · aktiv auf Büro-PC'), 'Büro-PC')
    assert.equal(activeOnPc('Void Code · active on Laptop 2'), 'Laptop 2')
    for (const no of ['', 'Void Code · aktiv auf ', 'Void Code ist gerade nicht aktiv (seit 14:33)', 'Ein Bot', null, 42]) assert.equal(activeOnPc(no), null, String(no))
  })

  test('the bot name keeps within Telegram\'s 64 characters', () => {
    assert.equal(botDisplayName('Werkbank'), 'Void Code · Werkbank')
    assert.ok(botDisplayName('x'.repeat(200)).length <= 64)
    assert.equal(botDisplayName(''), 'Void Code · PC')
  })

  test('only the window\'s own origins count as the window', () => {
    const prod = {}
    for (const ok of ['t3code://app', 't3code-dev://app']) assert.ok(windowOrigin(ok, prod), ok)
    for (const bad of ['https://evil.example', 'http://127.0.0.1.evil.example', 'null', 'http://127.0.0.1:5733', 'http://localhost', 'http://localhost:5173', 't3code://app/../x']) {
      assert.ok(!windowOrigin(bad, prod), bad)
    }
    // A dev build accepts exactly its own Vite dev server, nothing else on loopback.
    const dev = { VITE_DEV_SERVER_URL: 'http://localhost:5173/' }
    assert.ok(windowOrigin('http://localhost:5173', dev))
    assert.ok(!windowOrigin('http://localhost:5174', dev))
    assert.ok(!windowOrigin('http://127.0.0.1:5173', dev))
    assert.ok(!windowOrigin('https://evil.example', { VITE_DEV_SERVER_URL: 'https://evil.example' }))
  })

  test('pairing on the store: attempts survive a restart, so a lock does too', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-tg-repo-'))
    const file = path.join(dir, 's.sqlite')
    let now = Date.UTC(2026, 11, 9, 10)
    const clock = { now: () => now }
    let store = openStore(file, { clock })
    let pairing = createPairing({ repo: storePairingRepo(store), clock })
    pairing.issue()
    const from = { id: STRANGER, is_bot: false, first_name: 'X' }
    const chat = { id: STRANGER, type: 'private' }
    for (let i = 0; i < 5; i++) pairing.handleMessage({ from, chat, text: 'ABCD-2345' })
    store.close()
    store = openStore(file, { clock })
    pairing = createPairing({ repo: storePairingRepo(store), clock })
    now += 60_000
    assert.equal(pairing.handleMessage({ from, chat, text: 'ABCD-2345' }).kind, 'locked')
    assert.ok(store.strangerPairFailures({ since: 0 }).some(r => r.from_id === STRANGER))
    store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
})

describe('presence.cjs', () => {
  function fakeElectron() {
    const app = new EventEmitter()
    const powerMonitor = new EventEmitter()
    powerMonitor.idle = 0
    powerMonitor.state = 'active'
    powerMonitor.getSystemIdleTime = () => powerMonitor.idle
    powerMonitor.getSystemIdleState = () => powerMonitor.state
    const blockers = new Set()
    let next = 1
    const powerSaveBlocker = {
      start: type => {
        assert.equal(type, 'prevent-app-suspension')
        blockers.add(next)
        return next++
      },
      stop: id => blockers.delete(id),
    }
    return { app, powerMonitor, powerSaveBlocker, blockers, BrowserWindow: { getAllWindows: () => [] } }
  }

  async function service(t, answer = () => ({ ok: true, keepAwake: false })) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-tg-pres-'))
    const tokenFile = path.join(dir, 'token')
    fs.writeFileSync(tokenFile, 'secret-token')
    const got = []
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', c => (body += c))
      req.on('end', () => {
        got.push({ path: req.url, token: req.headers['x-void-token'], origin: req.headers.origin, body: JSON.parse(body) })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(answer(got.at(-1).body)))
      })
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    t.after(() => {
      server.close()
      fs.rmSync(dir, { recursive: true, force: true })
    })
    return { port: server.address().port, tokenFile, got }
  }

  test('reports idle time, events and quit with the token; holds the PC awake only when told', async t => {
    let keep = false
    const s = await service(t, () => ({ ok: true, keepAwake: keep }))
    const electron = fakeElectron()
    const p = createPresence({ electron, port: s.port, tokenFile: s.tokenFile, intervalMs: 50, log: () => {} })
    p.start()
    electron.powerMonitor.idle = 420
    await until(() => s.got.some(g => g.body.idleSec === 420), { what: 'an idle report' })
    assert.ok(s.got.every(g => g.token === 'secret-token' && g.path === '/v1/telegram/presence' && !g.origin))
    keep = true
    await until(() => electron.blockers.size === 1, { what: 'the blocker' })
    keep = false
    await until(() => electron.blockers.size === 0, { what: 'the blocker released' })
    electron.powerMonitor.emit('lock-screen')
    electron.powerMonitor.emit('suspend')
    await until(() => s.got.some(g => g.body.event === 'suspend') && s.got.some(g => g.body.event === 'lock'), { what: 'the events' })
    // Windows shutdown arrives per window; quit after it is not sent twice.
    const win = new EventEmitter()
    electron.app.emit('browser-window-created', {}, win)
    win.emit('session-end')
    electron.app.emit('before-quit')
    await until(() => s.got.some(g => g.body.event === 'session-end'), { what: 'session end' })
    await pause(150)
    assert.equal(s.got.filter(g => g.body.event === 'session-end' || g.body.event === 'quit').length, 1)
    const reports = s.got.length
    await pause(200)
    assert.equal(s.got.length, reports, 'no reports after quitting')
    p.stop()
  })

  test('no service, no token: nothing is held awake and nothing throws', async () => {
    const electron = fakeElectron()
    const p = createPresence({ electron, port: 9, tokenFile: path.join(os.tmpdir(), 'void-tg-no-such-token'), intervalMs: 50, log: () => {} })
    p.start()
    assert.equal(await p.report(), null)
    assert.equal(electron.blockers.size, 0)
    assert.equal(await p.quit('quit'), null)
    p.stop()
  })
})
