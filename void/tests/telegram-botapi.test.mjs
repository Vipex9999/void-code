// Telegram extension: the Bot API client (lib/botapi.mjs) against the in-process fake Bot API, and the fake's
// own Telegram behaviour that the other modules' tests rely on (offsets, long poll, 409, ids, edits, files).
//   node --test void/tests/telegram-botapi.test.mjs
import './lib/isolate.mjs'
import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import {
  createBotApi, TelegramError, redactToken, mayHaveSideEffect, parseRetryAfter, isPlausibleToken,
  isNotModified, isThreadNotFound, isCantParseEntities, isMessageGone, isReplyTargetGone, isQueryTooOld, isFileTooBig,
  PHOTO_LIMIT_BYTES,
} from '../features/telegram/lib/botapi.mjs'
import { startFakeBotApi, parseTelegramHtml } from './fixtures/telegram/fake-bot-api.mjs'

/** @type {Awaited<ReturnType<typeof startFakeBotApi>>} */
let fake
let logLines
let api
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'void-tg-botapi-'))

before(async () => {
  fake = await startFakeBotApi({ longPollMaxMs: 2000 })
})
after(async () => {
  await fake.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})
/** Once the fake has a call of this method and works on it: on a slow machine that takes longer than any fixed pause. */
const arrived = method => until(() => fake.callsOf(method).length, `${method} at the fake`)
async function until(what, name) {
  const end = Date.now() + 10_000
  while (!what()) {
    assert.ok(Date.now() < end, `waited 10 s for ${name}`)
    await new Promise(r => setTimeout(r, 5))
  }
}
beforeEach(() => {
  fake.reset()
  logLines = []
  api = createBotApi({ token: fake.token, baseUrl: fake.baseUrl, log: line => logLines.push(line) })
})

const rejectsKind = async (promise, kind, extra = {}) => {
  const err = await promise.then(() => assert.fail('expected a TelegramError'), e => e)
  assert.ok(err instanceof TelegramError, `expected TelegramError, got ${err?.name}: ${err?.message}`)
  assert.equal(err.kind, kind, `kind (${err.message})`)
  for (const [k, v] of Object.entries(extra)) assert.deepEqual(err[k], v, k)
  return err
}

// A port that refuses connections: bound once, then released.
async function closedPort() {
  const s = http.createServer()
  await new Promise(r => s.listen(0, '127.0.0.1', r))
  const { port } = s.address()
  await new Promise(r => s.close(r))
  return port
}

// ---------------------------------------------------------------- client: basics

test('getMe goes to /bot<token>/getMe and returns the result', async () => {
  const me = await api.call('getMe')
  assert.equal(me.is_bot, true)
  assert.equal(me.username, 'void_test_bot')
  assert.equal(fake.lastCall('getMe').status, 200)
  assert.equal(api.botId, 123456789)
  assert.equal(api.maskedToken, '123456789:••••')
})

test('JSON params: objects arrive as objects, undefined is left out, null kept as null', async () => {
  await api.call('sendMessage', { chat_id: 42, text: 'hi', reply_markup: { inline_keyboard: [[{ text: 'Ja', callback_data: 'v1|a|1|y' }]] }, message_thread_id: undefined, disable_notification: true })
  const call = fake.lastCall('sendMessage')
  assert.deepEqual(call.params.reply_markup, { inline_keyboard: [[{ text: 'Ja', callback_data: 'v1|a|1|y' }]] })
  assert.equal('message_thread_id' in call.params, false)
  assert.equal(call.params.disable_notification, true)
  assert.equal(fake.sent(42)[0].plain, 'hi')
})

test('base URL: https anywhere, http only on loopback, no query/credentials; trailing slash and path prefix kept right', () => {
  assert.equal(createBotApi({ token: 'x:abcd', baseUrl: 'https://api.telegram.org/' }).baseUrl, 'https://api.telegram.org')
  assert.equal(createBotApi({ token: 'x:abcd', baseUrl: 'http://127.0.0.1:9/tg/' }).baseUrl, 'http://127.0.0.1:9/tg')
  assert.equal(createBotApi({ token: 'x:abcd', baseUrl: 'http://localhost:9' }).baseUrl, 'http://localhost:9')
  assert.throws(() => createBotApi({ token: 'x:abcd', baseUrl: 'http://api.telegram.org' }), /only for 127/)
  assert.throws(() => createBotApi({ token: 'x:abcd', baseUrl: 'http://10.0.0.5:8081' }), /only for 127/)
  assert.throws(() => createBotApi({ token: 'x:abcd', baseUrl: 'ftp://x' }), /http/)
  assert.throws(() => createBotApi({ token: 'x:abcd', baseUrl: 'https://a.example/?x=1' }), /query/)
  assert.throws(() => createBotApi({ token: 'x:abcd', baseUrl: 'https://u:p@a.example' }), /credentials/)
  assert.throws(() => createBotApi({ token: 'x:abcd', baseUrl: 'not a url' }), /valid URL/)
})

test('a path prefix in the base URL is used for the method route', async () => {
  // Reverse proxies (and a local Bot API server behind one) mount the API under a path.
  const prefixed = createBotApi({ token: fake.token, baseUrl: `${fake.baseUrl}/prefix`, fetch: (url, init) => globalThis.fetch(url.replace('/prefix', ''), init) })
  const seen = []
  const spy = createBotApi({ token: fake.token, baseUrl: `${fake.baseUrl}/prefix`, fetch: async url => { seen.push(url); return new Response('{"ok":true,"result":1}') } })
  await spy.call('getMe')
  assert.equal(seen[0], `${fake.baseUrl}/prefix/bot${fake.token}/getMe`)
  assert.equal((await prefixed.call('getMe')).is_bot, true)
})

test('invalid method names and token formats are refused locally, without a request', async () => {
  const before = fake.calls.length
  await rejectsKind(api.call('../file/x'), 'bad_request', { local: true })
  await rejectsKind(api.call('send Message'), 'bad_request', { local: true })
  const broken = createBotApi({ token: '12345:abc def/../x', baseUrl: fake.baseUrl })
  await rejectsKind(broken.call('getMe'), 'unauthorized', { local: true, reason: 'invalid_token' })
  await rejectsKind(createBotApi({ token: '', baseUrl: fake.baseUrl }).call('getMe'), 'unauthorized')
  assert.equal(fake.calls.length, before)
  assert.equal(isPlausibleToken('123456789:AAH-x_y'), true)
  assert.equal(isPlausibleToken('123 456'), false)
  assert.equal(isPlausibleToken(undefined), false)
})

// ---------------------------------------------------------------- client: error classification

test('Telegram refusals map to kinds: 400 bad_request, 403 forbidden, 409 conflict, 401 and 404 unauthorized', async () => {
  const e400 = await rejectsKind(api.call('sendMessage', { chat_id: 42, text: '' }), 'bad_request', { code: 400 })
  assert.match(e400.description, /message text is empty/)
  assert.equal(e400.retryable, false)

  fake.blockChat(42)
  await rejectsKind(api.call('sendMessage', { chat_id: 42, text: 'x' }), 'forbidden', { code: 403 })

  fake.conflict({ times: 1 })
  const e409 = await rejectsKind(api.call('getUpdates', { timeout: 0 }), 'conflict', { code: 409 })
  assert.match(e409.description, /only one bot instance/)

  const wrong = createBotApi({ token: ['123456789', 'AAwrongwrongwrongwrongwrongwrongwro'].join(':'), baseUrl: fake.baseUrl })
  await rejectsKind(wrong.call('getMe'), 'unauthorized', { code: 401 })
  await rejectsKind(api.call('noSuchMethod'), 'unauthorized', { code: 404 })
})

test('429: retryAfter from parameters.retry_after, else from the description, else the Retry-After header', async () => {
  fake.flood(7)
  const err = await rejectsKind(api.call('sendMessage', { chat_id: 1, text: 'a' }), 'flood', { code: 429, retryAfter: 7 })
  assert.equal(err.retryable, true)
  assert.equal(fake.sent(1).length, 0, 'a flood refusal posts nothing')

  fake.inject({ method: 'sendMessage', error_code: 429, description: 'Too Many Requests: retry after 12' })
  await rejectsKind(api.call('sendMessage', { chat_id: 1, text: 'a' }), 'flood', { retryAfter: 12 })

  fake.inject({ method: 'sendMessage', error_code: 429, description: 'Too Many Requests' })
  await rejectsKind(api.call('sendMessage', { chat_id: 1, text: 'a' }), 'flood', { retryAfter: null })

  assert.equal(parseRetryAfter({}, '9'), 9)
  assert.equal(parseRetryAfter({ parameters: { retry_after: 0 } }, '9'), 0)
  assert.equal(parseRetryAfter(null, ''), null)
})

test('a send that timed out after Telegram handled it is "unclear" (message is in the chat: never resend)', async () => {
  fake.inject({ method: 'sendMessage', delayResponseMs: 400 })
  const err = await rejectsKind(api.call('sendMessage', { chat_id: 5, text: 'Freigabe?' }, { timeoutMs: 100 }), 'unclear', { aborted: false })
  assert.equal(err.retryable, false)
  // This is exactly why: the fake stored it.
  assert.equal(fake.sent(5).length, 1)
})

test('a method without side effects that times out is "timeout" (safe to repeat)', async () => {
  fake.inject({ method: 'getMe', hang: true })
  const err = await rejectsKind(api.call('getMe', {}, { timeoutMs: 80 }), 'timeout')
  assert.equal(err.retryable, true)
  // edits and callback answers are repeatable: a repeat ends in "not modified" / "query too old"
  fake.inject({ method: 'editMessageText', hang: true })
  await rejectsKind(api.call('editMessageText', { chat_id: 1, message_id: 1, text: 'x' }, { timeoutMs: 80 }), 'timeout')
})

test('a lost answer (applied, then the connection drops) is unclear for sends and network for reads', async () => {
  fake.inject({ method: 'sendMessage', lose: true })
  const err = await rejectsKind(api.call('sendMessage', { chat_id: 9, text: 'x' }), 'unclear')
  assert.ok(err.causeCode, 'keeps the transport code for diagnostics')
  assert.equal(fake.sent(9).length, 1)
  fake.inject({ method: 'getMe', lose: true })
  await rejectsKind(api.call('getMe'), 'network')
})

test('a refused connection never left: "network" even for a send, so the outbox may retry it', async () => {
  const dead = createBotApi({ token: fake.token, baseUrl: `http://127.0.0.1:${await closedPort()}` })
  const err = await rejectsKind(dead.call('sendMessage', { chat_id: 1, text: 'x' }), 'network', { causeCode: 'ECONNREFUSED' })
  assert.equal(err.retryable, true)
})

test('transport codes after the write (reset, socket closed) are unclear for sends; connect-phase codes are network', async () => {
  const failing = cause => createBotApi({ token: fake.token, baseUrl: fake.baseUrl, fetch: async () => { throw new TypeError('fetch failed', { cause }) } })
  const code = c => Object.assign(new Error(`boom ${c}`), { code: c })
  await rejectsKind(failing(code('ECONNRESET')).call('sendMessage', { chat_id: 1, text: 'x' }), 'unclear')
  await rejectsKind(failing(code('UND_ERR_SOCKET')).call('sendDocument', { chat_id: 1, document: 'id' }), 'unclear')
  await rejectsKind(failing(code('ENOTFOUND')).call('sendMessage', { chat_id: 1, text: 'x' }), 'network')
  await rejectsKind(failing(code('UND_ERR_CONNECT_TIMEOUT')).call('sendMessage', { chat_id: 1, text: 'x' }), 'network')
  // Happy eyeballs wraps every attempt in an AggregateError.
  await rejectsKind(failing(new AggregateError([code('ECONNREFUSED'), code('EHOSTUNREACH')], 'all failed')).call('sendMessage', { chat_id: 1, text: 'x' }), 'network')
  // Nothing we recognise: for a send that means "maybe".
  await rejectsKind(failing(new Error('weird')).call('sendMessage', { chat_id: 1, text: 'x' }), 'unclear')
  await rejectsKind(failing(code('ECONNRESET')).call('getUpdates', {}), 'network')
})

test('5xx and unreadable answers: unclear for sends, network for reads; sideEffect can be overridden', async () => {
  fake.inject({ method: 'sendMessage', status: 502 })
  await rejectsKind(api.call('sendMessage', { chat_id: 1, text: 'x' }), 'unclear', { code: 502 })
  fake.inject({ method: 'getMe', status: 502 })
  await rejectsKind(api.call('getMe'), 'network', { code: 502 })
  fake.inject({ method: 'sendMessage', error_code: 500, description: 'Internal Server Error' })
  await rejectsKind(api.call('sendMessage', { chat_id: 1, text: 'x' }), 'unclear', { code: 500 })
  fake.inject({ method: 'sendMessage', status: 200, body: '<html>oops', apply: true })
  await rejectsKind(api.call('sendMessage', { chat_id: 1, text: 'x' }), 'unclear', { code: 200 })
  fake.inject({ method: 'setMyName', status: 200, body: 'garbage' })
  await rejectsKind(api.call('setMyName', { name: 'x' }), 'network')
  fake.inject({ method: 'editMessageText', status: 503 })
  await rejectsKind(api.call('editMessageText', { chat_id: 1, message_id: 1, text: 'x' }, { sideEffect: true }), 'unclear')
})

test('which methods count as side effects', () => {
  for (const m of ['sendMessage', 'sendDocument', 'sendPhoto', 'sendVoice', 'sendMediaGroup', 'copyMessage', 'forwardMessages', 'createForumTopic']) assert.equal(mayHaveSideEffect(m), true, m)
  for (const m of ['sendChatAction', 'sendMessageDraft', 'editMessageText', 'answerCallbackQuery', 'getUpdates', 'getMe', 'deleteMessage', 'setMyCommands', 'getFile']) assert.equal(mayHaveSideEffect(m), false, m)
})

test('the caller\'s signal: an abort is flagged as aborted (not a deadline), before or during the call', async () => {
  const pre = new AbortController()
  pre.abort()
  await rejectsKind(api.call('getMe', {}, { signal: pre.signal }), 'timeout', { aborted: true, local: true })

  fake.inject({ method: 'getUpdates', hang: true })
  const ctl = new AbortController()
  const pending = api.call('getUpdates', { timeout: 30 }, { signal: ctl.signal })
  await fake.waitForCall(c => c.method === 'getUpdates' && c.hung)
  ctl.abort()
  await rejectsKind(pending, 'timeout', { aborted: true })
  // A send cancelled after it reached the server: the caller stopped, but it may be in the chat.
  const send = new AbortController()
  fake.inject({ method: 'sendMessage', hang: true })
  const p2 = api.call('sendMessage', { chat_id: 3, text: 'x' }, { signal: send.signal })
  await fake.waitForCall(c => c.method === 'sendMessage' && c.hung)
  send.abort()
  await rejectsKind(p2, 'unclear', { aborted: true })
})

test('getUpdates gets a deadline longer than its long poll by default', async () => {
  // The fake answers a long poll after min(timeout, longPollMaxMs); a 2 s poll must not be cut at 2 s.
  const t0 = Date.now()
  const updates = await api.call('getUpdates', { timeout: 1 })
  assert.deepEqual(updates, [])
  assert.ok(Date.now() - t0 >= 900, 'waited for the long poll')
})

test('error predicates read Telegram\'s descriptions', async () => {
  const sent = await api.call('sendMessage', { chat_id: 7, text: 'a' })
  const same = await api.call('editMessageText', { chat_id: 7, message_id: sent.message_id, text: 'a' }).catch(e => e)
  assert.ok(isNotModified(same))
  assert.ok(isThreadNotFound(await api.call('sendMessage', { chat_id: 7, text: 'a', message_thread_id: 999 }).catch(e => e)))
  assert.ok(isCantParseEntities(await api.call('sendMessage', { chat_id: 7, text: '<b>a', parse_mode: 'HTML' }).catch(e => e)))
  assert.ok(isMessageGone(await api.call('editMessageText', { chat_id: 7, message_id: 999, text: 'b' }).catch(e => e)))
  assert.ok(isReplyTargetGone(await api.call('sendMessage', { chat_id: 7, text: 'a', reply_parameters: { message_id: 999 } }).catch(e => e)))
  assert.ok(isQueryTooOld(await api.call('answerCallbackQuery', { callback_query_id: 'nope' }).catch(e => e)))
  assert.ok(!isNotModified(new Error('message is not modified')), 'only TelegramErrors')
})

// ---------------------------------------------------------------- client: token never leaks

test('the token never appears in error messages, stacks, descriptions or log lines', async () => {
  const t = fake.token
  // Telegram (or a proxy) echoing the URL back in its description.
  fake.inject({ method: 'sendMessage', error_code: 400, description: `Bad Request: see https://api.telegram.org/bot${t}/sendMessage and ${t}` })
  const e1 = await api.call('sendMessage', { chat_id: 1, text: 'x' }).catch(e => e)
  const dead = createBotApi({ token: t, baseUrl: `http://127.0.0.1:${await closedPort()}`, log: l => logLines.push(l) })
  const e2 = await dead.call('getMe').catch(e => e)
  const e3 = await createBotApi({ token: t, baseUrl: fake.baseUrl, fetch: async url => { throw new TypeError(`fetch failed for ${url}`) }, log: l => logLines.push(l) }).call('getMe').catch(e => e)
  for (const e of [e1, e2, e3]) {
    assert.ok(e instanceof TelegramError)
    for (const text of [e.message, e.stack, e.description, JSON.stringify(e), String(e.causeCode)]) assert.ok(!text.includes(t), `leaked in: ${text}`)
    assert.ok(!e.stack.includes(t.split(':')[1]))
  }
  assert.match(e1.description, /\/bot<token>\/sendMessage/)
  assert.ok(logLines.length >= 3, 'failures are logged')
  for (const line of logLines) assert.ok(!line.includes(t.split(':')[1]), `leaked in log: ${line}`)
  // An object logger works the same way; a throwing logger does not turn failures into crashes.
  const objLog = []
  const viaObj = createBotApi({ token: t, baseUrl: fake.baseUrl, log: { warn: l => objLog.push(l), debug: () => {} } })
  fake.inject({ method: 'getMe', error_code: 400, description: `x ${t}` })
  await viaObj.call('getMe').catch(() => {})
  assert.equal(objLog.length, 1)
  assert.ok(!objLog[0].includes(t))
  const throwing = createBotApi({ token: t, baseUrl: fake.baseUrl, log: () => { throw new Error('logger down') } })
  fake.inject({ method: 'getMe', error_code: 400, description: 'x' })
  await rejectsKind(throwing.call('getMe'), 'bad_request')
})

test('redactToken: the given token, /bot<…>/ URL parts and anything token-shaped', () => {
  const real = ['7123456789', 'AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0'].join(':')
  assert.equal(redactToken(`x ${real} y`), 'x <token> y')
  assert.equal(redactToken(`GET /bot${real}/getMe`), 'GET /bot<token>/getMe')
  assert.equal(redactToken('https://api.telegram.org/file/botABC:short/voice/f.oga'), 'https://api.telegram.org/file/bot<token>/voice/f.oga')
  assert.equal(redactToken('token TEST:tok here', 'TEST:tok'), 'token <token> here')
  assert.equal(redactToken(null), '')
  assert.equal(redactToken('nothing secret: 12:34'), 'nothing secret: 12:34')
})

// ---------------------------------------------------------------- client: uploads

test('sendDocument from a path: multipart with the exact bytes, file name, caption and JSON reply_markup', async () => {
  const file = path.join(tmp, 'report.pdf')
  const bytes = crypto.randomBytes(300_000)
  fs.writeFileSync(file, bytes)
  const msg = await api.call('sendDocument', { chat_id: 42, caption: '<b>Bericht</b>', parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: 'OK', callback_data: 'v1|d|1|ok' }]] } }, { files: { document: { path: file, contentType: 'application/pdf' } } })
  assert.equal(msg.document.file_name, 'report.pdf')
  assert.equal(msg.document.mime_type, 'application/pdf')
  assert.equal(msg.caption, 'Bericht')
  const call = fake.lastCall('sendDocument')
  assert.equal(call.files.document.sha256, crypto.createHash('sha256').update(bytes).digest('hex'))
  assert.equal(call.files.document.size, bytes.length)
  assert.deepEqual(call.params.reply_markup.inline_keyboard[0][0], { text: 'OK', callback_data: 'v1|d|1|ok' })
  assert.equal(call.params.chat_id, 42)
  // The uploaded file can be fetched back like any Telegram file.
  const back = await api.getFileAndDownload(msg.document.file_id)
  assert.ok(back.data.equals(bytes))
})

test('sendPhoto and sendVoice from memory; the file name is reduced to its base name', async () => {
  const photo = await api.call('sendPhoto', { chat_id: 1 }, { files: { photo: { data: Buffer.from('jpegbytes'), filename: '../../secret/shot.jpg', contentType: 'image/jpeg' } } })
  assert.ok(Array.isArray(photo.photo))
  assert.equal(fake.lastCall('sendPhoto').files.photo.filename, 'shot.jpg')
  const voice = await api.call('sendVoice', { chat_id: 1, duration: 4 }, { files: { voice: { data: new Uint8Array([79, 103, 103, 83]), filename: 'note.ogg', contentType: 'audio/ogg' } } })
  assert.equal(voice.voice.duration, 4)
  assert.equal(voice.voice.mime_type, 'audio/ogg')
  assert.deepEqual([...fake.lastCall('sendVoice').files.voice.data], [79, 103, 103, 83])
})

test('uploads are refused locally when the file is missing or over the limit (no request made)', async () => {
  const before = fake.calls.length
  const missing = await rejectsKind(api.call('sendDocument', { chat_id: 1 }, { files: { document: { path: path.join(tmp, 'nope.bin') } } }), 'bad_request', { local: true, reason: 'file_missing' })
  assert.ok(!missing.message.includes(tmp), 'no local path in the message either')
  const big = await rejectsKind(api.call('sendPhoto', { chat_id: 1 }, { files: { photo: { data: new Blob([new Uint8Array(PHOTO_LIMIT_BYTES + 1)]), filename: 'big.png' } } }), 'bad_request', { local: true, reason: 'file_too_big', code: 413 })
  assert.ok(isFileTooBig(big))
  await rejectsKind(api.call('sendDocument', { chat_id: 1 }, { files: { document: {} } }), 'bad_request', { reason: 'file_missing' })
  assert.equal(fake.calls.length, before)
})

test('an upload that times out after delivery is unclear like any send', async () => {
  fake.inject({ method: 'sendDocument', delayResponseMs: 300 })
  await rejectsKind(api.call('sendDocument', { chat_id: 1 }, { files: { document: { data: 'abc', filename: 'a.txt' } }, timeoutMs: 80 }), 'unclear')
})

// ---------------------------------------------------------------- client: downloads

test('getFileAndDownload: into memory and into a file (atomic, no .part left), with sha256', async () => {
  const bytes = crypto.randomBytes(70_000)
  const upd = fake.pushDocument({ chatId: 42, data: bytes, fileName: 'log.txt' })
  const fileId = upd.message.document.file_id
  const mem = await api.getFileAndDownload(fileId)
  assert.equal(mem.bytes, bytes.length)
  assert.ok(mem.data.equals(bytes))
  assert.equal(mem.sha256, crypto.createHash('sha256').update(bytes).digest('hex'))
  assert.equal(mem.file.file_id, fileId)

  const dest = path.join(tmp, 'inbox', 'K7', 'log.txt')
  const onDisk = await api.getFileAndDownload(fileId, { toFile: dest })
  assert.equal(onDisk.path, dest)
  assert.ok(fs.readFileSync(dest).equals(bytes))
  assert.deepEqual(fs.readdirSync(path.dirname(dest)), ['log.txt'])
})

test('downloads: files over the limit are refused before any byte moves (reported size) or while streaming (lying size)', async () => {
  const big = fake.pushDocument({ chatId: 42, data: Buffer.alloc(10), size: 25 * 1024 * 1024, fileName: 'big.zip' })
  const before = fake.callsOf('download').length
  // Telegram itself refuses getFile over 20 MB.
  assert.ok(isFileTooBig(await api.getFileAndDownload(big.message.document.file_id).catch(e => e)))
  // A smaller own limit is checked against the size Telegram reports, without downloading.
  const mid = fake.pushDocument({ chatId: 42, data: Buffer.alloc(5000), fileName: 'mid.bin' })
  const err = await rejectsKind(api.getFileAndDownload(mid.message.document.file_id, { maxBytes: 1000 }), 'bad_request', { reason: 'file_too_big' })
  assert.equal(err.local, true)
  assert.equal(fake.callsOf('download').length, before)
  // getFile claims small, the server's Content-Length says more: refused before reading the body.
  const liar = fake.addFile(Buffer.alloc(5000), { size: 100 })
  const dest = path.join(tmp, 'liar', 'x.bin')
  await rejectsKind(api.getFileAndDownload(liar.file_id, { maxBytes: 1000, toFile: dest }), 'bad_request', { reason: 'file_too_big' })
  assert.equal(fs.existsSync(dest), false)
  // No Content-Length at all: the stream is cut at the limit and no partial file is left behind.
  fake.inject({ method: 'download', chunked: true })
  await rejectsKind(api.getFileAndDownload(liar.file_id, { maxBytes: 3000, toFile: dest }), 'bad_request', { reason: 'file_too_big' })
  assert.deepEqual(fs.readdirSync(path.dirname(dest)), [])
  // The same transfer under the limit completes chunk by chunk.
  fake.inject({ method: 'download', chunked: true })
  assert.equal((await api.getFileAndDownload(liar.file_id, { maxBytes: 6000, toFile: dest })).bytes, 5000)
  assert.equal(fs.statSync(dest).size, 5000)
})

test('downloads: expired link is bad_request (not a token problem), a cut-off transfer leaves no file, paths cannot escape', async () => {
  const doc = fake.pushDocument({ chatId: 42, data: crypto.randomBytes(4000), fileName: 'a.bin' })
  const fileId = doc.message.document.file_id
  fake.expireFile(fileId)
  await rejectsKind(api.getFileAndDownload(fileId), 'bad_request', { code: 404 })

  const doc2 = fake.pushDocument({ chatId: 42, data: crypto.randomBytes(200_000), fileName: 'b.bin' })
  fake.inject({ method: 'download', lose: true })
  const dest = path.join(tmp, 'cut', 'b.bin')
  await rejectsKind(api.getFileAndDownload(doc2.message.document.file_id, { toFile: dest }), 'network')
  assert.deepEqual(fs.readdirSync(path.dirname(dest)), [])

  const before = fake.calls.length
  for (const bad of ['../etc/passwd', '/abs/x', 'a/../../b', 'C:\\x', 'https://evil.example/x', 'a//b', 'a?x=1', '']) {
    await rejectsKind(api.download(bad), 'bad_request', { reason: 'invalid_path' })
  }
  assert.equal(fake.calls.length, before)
  await rejectsKind(api.getFileAndDownload('unknown-id'), 'bad_request', { code: 400 })
})

test('downloads: a hung transfer ends at the deadline as "timeout"', async () => {
  const doc = fake.pushDocument({ chatId: 42, data: Buffer.from('abc'), fileName: 'a.txt' })
  fake.inject({ method: 'download', hang: true })
  await rejectsKind(api.getFileAndDownload(doc.message.document.file_id, { timeoutMs: 100 }), 'timeout')
})

// ---------------------------------------------------------------- fake: updates, offsets, long poll, 409

test('fake: updates stay until an offset past them confirms them (save-then-ack relies on this)', async () => {
  const u1 = fake.pushMessage({ chatId: 42, text: 'eins' })
  const u2 = fake.pushMessage({ chatId: 42, text: 'zwei' })
  assert.equal(u2.update_id, u1.update_id + 1)
  const first = await api.call('getUpdates', { timeout: 0 })
  assert.deepEqual(first.map(u => u.message.text), ['eins', 'zwei'])
  // A crash before the offset moved: the same updates come again.
  const again = await api.call('getUpdates', { timeout: 0 })
  assert.deepEqual(again.map(u => u.update_id), [u1.update_id, u2.update_id])
  const rest = await api.call('getUpdates', { offset: u1.update_id + 1, timeout: 0 })
  assert.deepEqual(rest.map(u => u.update_id), [u2.update_id])
  assert.equal(fake.confirmedUpTo, u1.update_id)
  await api.call('getUpdates', { offset: u2.update_id + 1, timeout: 0 })
  assert.equal(fake.pendingUpdates().length, 0)
  // limit
  for (let i = 0; i < 5; i++) fake.pushMessage({ chatId: 42, text: `m${i}` })
  assert.equal((await api.call('getUpdates', { limit: 2, timeout: 0 })).length, 2)
  // negative offset: only the last one survives
  const last = await api.call('getUpdates', { offset: -1, timeout: 0 })
  assert.deepEqual(last.map(u => u.message.text), ['m4'])
  assert.equal(fake.pendingUpdates().length, 1)
})

test('fake: a long poll answers as soon as an update arrives, and empty after the timeout', async () => {
  const t0 = Date.now()
  const pending = api.call('getUpdates', { timeout: 30 })
  setTimeout(() => fake.pushCallback({ chatId: 42, messageId: 1, data: 'v1|q|1|a' }), 100)
  const updates = await pending
  assert.equal(updates.length, 1)
  assert.equal(updates[0].callback_query.data, 'v1|q|1|a')
  assert.ok(Date.now() - t0 < 1500)
})

test('fake: a second getUpdates terminates the waiting one with 409; a webhook blocks getUpdates with 409', async () => {
  const other = createBotApi({ token: fake.token, baseUrl: fake.baseUrl })
  const firstPoll = api.call('getUpdates', { timeout: 30 })
  await arrived('getUpdates')
  const secondPoll = other.call('getUpdates', { timeout: 1 })
  const err = await rejectsKind(firstPoll, 'conflict', { code: 409 })
  assert.match(err.description, /terminated by other getUpdates request/)
  assert.deepEqual(await secondPoll, [])

  await api.call('setWebhook', { url: 'https://example.invalid/hook' })
  assert.match((await rejectsKind(api.call('getUpdates', { timeout: 0 }), 'conflict')).description, /webhook is active/)
  assert.equal((await api.call('getWebhookInfo')).url, 'https://example.invalid/hook')
  fake.pushMessage({ chatId: 1, text: 'old' })
  await api.call('deleteWebhook', { drop_pending_updates: true })
  assert.deepEqual(await api.call('getUpdates', { timeout: 0 }), [])
})

test('fake: a long poll whose client went away does not count as a second poller', async () => {
  const ctl = new AbortController()
  const gone = api.call('getUpdates', { timeout: 30 }, { signal: ctl.signal })
  await arrived('getUpdates')
  ctl.abort()
  await gone.catch(() => {})
  await until(() => !fake.poll, 'the fake to see that the client is gone')
  fake.pushMessage({ chatId: 1, text: 'x' })
  assert.equal((await api.call('getUpdates', { timeout: 1 })).length, 1)
})

test('fake: allowed_updates filters types and is remembered; without it reactions are opt-in', async () => {
  fake.pushUpdate({ message_reaction: { chat: { id: 1 }, message_id: 1 } })
  fake.pushMessage({ chatId: 1, text: 'hi' })
  assert.deepEqual((await api.call('getUpdates', { timeout: 0 })).map(u => Object.keys(u)[1]), ['message'])
  fake.pushUpdate({ message_reaction: { chat: { id: 1 }, message_id: 1 } })
  fake.pushUpdate({ edited_message: { message_id: 1, chat: { id: 1 }, text: 'e' } })
  const got = await api.call('getUpdates', { timeout: 0, allowed_updates: ['message', 'message_reaction'] })
  assert.deepEqual(got.map(u => Object.keys(u)[1]), ['message', 'message_reaction'])
  fake.pushUpdate({ edited_message: { message_id: 1, chat: { id: 1 }, text: 'e2' } })
  assert.equal((await api.call('getUpdates', { offset: got.at(-1).update_id + 1, timeout: 0 })).length, 0, 'setting kept')
})

// ---------------------------------------------------------------- fake: messages, edits, callbacks

test('fake: one message_id counter per chat for both directions; replies carry the original', async () => {
  const a = await api.call('sendMessage', { chat_id: 100, text: 'Frage?' })
  const u = fake.pushMessage({ chatId: 100, text: 'Antwort', replyTo: a.message_id })
  const b = await api.call('sendMessage', { chat_id: 100, text: 'Danke', reply_parameters: { message_id: u.message.message_id } })
  const other = await api.call('sendMessage', { chat_id: 200, text: 'x' })
  assert.deepEqual([a.message_id, u.message.message_id, b.message_id, other.message_id], [1, 2, 3, 1])
  assert.equal(u.message.reply_to_message.text, 'Frage?')
  assert.equal(u.message.reply_to_message.from.is_bot, true)
  assert.equal(b.reply_to_message.text, 'Antwort')
  assert.equal(u.message.chat.type, 'private')
  // allow_sending_without_reply sends anyway
  const c = await api.call('sendMessage', { chat_id: 100, text: 'y', reply_parameters: { message_id: 999, allow_sending_without_reply: true } })
  assert.equal(c.reply_to_message, undefined)
  // commands carry a bot_command entity like Telegram's
  assert.deepEqual(fake.pushMessage({ chatId: 100, text: '/start abc' }).message.entities, [{ type: 'bot_command', offset: 0, length: 6 }])
})

test('fake: edits apply, "not modified" for identical content, user messages cannot be edited, deletes', async () => {
  const kb = { inline_keyboard: [[{ text: 'Ja', callback_data: 'v1|a|K7|y' }]] }
  const m = await api.call('sendMessage', { chat_id: 1, text: '<b>Frage</b>', parse_mode: 'HTML', reply_markup: kb })
  await rejectsKind(api.call('editMessageText', { chat_id: 1, message_id: m.message_id, text: '<b>Frage</b>', parse_mode: 'HTML', reply_markup: kb }), 'bad_request')
  const edited = await api.call('editMessageText', { chat_id: 1, message_id: m.message_id, text: '<b>Frage</b> ✓ beantwortet', parse_mode: 'HTML' })
  assert.equal(edited.text, 'Frage ✓ beantwortet')
  assert.equal(edited.reply_markup, undefined, 'buttons removed by an edit without reply_markup')
  const log = fake.sent(1)[0]
  assert.equal(log.edits.length, 1)
  assert.equal(log.text, '<b>Frage</b> ✓ beantwortet')
  assert.equal(log.reply_markup, null)
  const um = fake.pushMessage({ chatId: 1, text: 'mine' }).message
  assert.match((await api.call('editMessageText', { chat_id: 1, message_id: um.message_id, text: 'x' }).catch(e => e)).description, /can't be edited/)
  await api.call('editMessageReplyMarkup', { chat_id: 1, message_id: m.message_id, reply_markup: kb })
  assert.deepEqual(fake.message(1, m.message_id).reply_markup, kb)
  assert.equal(await api.call('deleteMessage', { chat_id: 1, message_id: m.message_id }), true)
  assert.equal(fake.sent(1)[0].deleted, true)
  assert.ok(isMessageGone(await api.call('deleteMessage', { chat_id: 1, message_id: m.message_id }).catch(e => e)))
})

test('fake: callback queries are answered once; expired ones and unknown ids are "too old"', async () => {
  const m = await api.call('sendMessage', { chat_id: 42, text: 'Q', reply_markup: { inline_keyboard: [[{ text: 'A', callback_data: 'v1|q|1|a' }]] } })
  const { callback_query: cq } = fake.pushCallback({ chatId: 42, messageId: m.message_id, data: 'v1|q|1|a' })
  assert.equal(cq.from.id, 42)
  assert.equal(cq.message.message_id, m.message_id)
  assert.equal(cq.message.reply_markup.inline_keyboard[0][0].callback_data, 'v1|q|1|a')
  assert.equal(await api.call('answerCallbackQuery', { callback_query_id: cq.id, text: '✓ Erledigt' }), true)
  assert.deepEqual(fake.callbackAnswer(cq.id), { text: '✓ Erledigt', show_alert: false, url: null, cache_time: 0 })
  assert.ok(isQueryTooOld(await api.call('answerCallbackQuery', { callback_query_id: cq.id }).catch(e => e)))
  const { callback_query: late } = fake.pushCallback({ chatId: 42, messageId: m.message_id, data: 'v1|q|1|a' })
  fake.expireCallback(late.id)
  assert.ok(isQueryTooOld(await api.call('answerCallbackQuery', { callback_query_id: late.id }).catch(e => e)))
  // A tap from someone else, on a message the bot no longer has: inaccessible message (date 0).
  const { callback_query: stranger } = fake.pushCallback({ chatId: 42, fromId: 666, messageId: 999, data: 'x' })
  assert.equal(stranger.from.id, 666)
  assert.equal(stranger.message.date, 0)
})

test('fake: HTML is parsed like Telegram: supported tags, entities, UTF-16 length after parsing', async () => {
  assert.equal(parseTelegramHtml('<b>a</b> &lt;x&gt; &amp; &quot; &#128512; &#x41; <a href="https://x.y">l</a> <span class="tg-spoiler">s</span> <pre><code class="language-js">c</code></pre>'), 'a <x> & " 😀 A l s c')
  for (const bad of ['<b>a', 'a < b', 'x & y', '<div>x</div>', '<b><i>x</b></i>', '&nbsp;', '</b>', '<span>x</span>']) {
    assert.throws(() => parseTelegramHtml(bad), /can't parse entities/, bad)
  }
  // 4096 visible characters pass even though the HTML is longer; 4097 do not.
  await api.call('sendMessage', { chat_id: 1, text: `<b>${'a'.repeat(4096)}</b>`, parse_mode: 'HTML' })
  await rejectsKind(api.call('sendMessage', { chat_id: 1, text: 'a'.repeat(4097) }), 'bad_request')
  // Emoji count as two UTF-16 units, like Telegram counts them.
  await api.call('sendMessage', { chat_id: 1, text: '😀'.repeat(2048) })
  await rejectsKind(api.call('sendMessage', { chat_id: 1, text: `${'😀'.repeat(2048)}a` }), 'bad_request')
  await rejectsKind(api.call('sendMessage', { chat_id: 1, text: '<b> </b>', parse_mode: 'HTML' }), 'bad_request')
  // Without parse_mode the tags are just text.
  assert.equal((await api.call('sendMessage', { chat_id: 1, text: '<b>x' })).text, '<b>x')
  // Captions: 1024.
  await rejectsKind(api.call('sendDocument', { chat_id: 1, caption: 'c'.repeat(1025) }, { files: { document: { data: 'x', filename: 'a.txt' } } }), 'bad_request')
})

test('fake: callback_data must be 1–64 bytes (UTF-8)', async () => {
  const kb = data => ({ inline_keyboard: [[{ text: 'x', callback_data: data }]] })
  await api.call('sendMessage', { chat_id: 1, text: 'ok', reply_markup: kb('v1|a|K7|' + 'x'.repeat(56)) })
  const err = await rejectsKind(api.call('sendMessage', { chat_id: 1, text: 'no', reply_markup: kb('ä'.repeat(33)) }), 'bad_request')
  assert.match(err.description, /BUTTON_DATA_INVALID/)
  await rejectsKind(api.call('sendMessage', { chat_id: 1, text: 'no', reply_markup: kb('') }), 'bad_request')
})

test('fake: topics, blocked chats, strict chats and the per-chat rate limit', async () => {
  const topic = await api.call('createForumTopic', { chat_id: 5, name: 'Webshop · Login' })
  const inTopic = await api.call('sendMessage', { chat_id: 5, text: 'x', message_thread_id: topic.message_thread_id })
  assert.equal(inTopic.message_thread_id, topic.message_thread_id)
  fake.deleteTopic(5, topic.message_thread_id)
  assert.ok(isThreadNotFound(await api.call('sendMessage', { chat_id: 5, text: 'x', message_thread_id: topic.message_thread_id }).catch(e => e)))

  const strict = await startFakeBotApi({ strictChats: true, chatRateLimit: { max: 2, perMs: 60_000 } })
  try {
    const s = createBotApi({ token: strict.token, baseUrl: strict.baseUrl })
    assert.match((await s.call('sendMessage', { chat_id: 9, text: 'x' }).catch(e => e)).description, /chat not found/)
    strict.pushMessage({ chatId: 9, text: '/start' })
    await s.call('sendMessage', { chat_id: 9, text: '1' })
    await s.call('sendMessage', { chat_id: 9, text: '2' })
    const flood = await rejectsKind(s.call('sendMessage', { chat_id: 9, text: '3' }), 'flood')
    assert.ok(flood.retryAfter >= 1 && flood.retryAfter <= 60)
    assert.equal(strict.sent(9).length, 2)
  } finally {
    await strict.close()
  }
})

test('fake: inject affects exactly `times` matching calls, then the method works again', async () => {
  const rule = fake.inject({ method: 'sendMessage', match: p => p.message_thread_id === 77, times: 2, error_code: 400, description: 'Bad Request: message thread not found' })
  await api.call('sendMessage', { chat_id: 1, text: 'flat' })
  fake.addTopic(1)
  await rejectsKind(api.call('sendMessage', { chat_id: 1, text: 'a', message_thread_id: 77 }), 'bad_request')
  await rejectsKind(api.call('sendMessage', { chat_id: 1, text: 'a', message_thread_id: 77 }), 'bad_request')
  assert.equal(rule.used, 2)
  // after the rule is used up, Telegram's own rules apply again (77 is not a topic here)
  assert.ok(isThreadNotFound(await api.call('sendMessage', { chat_id: 1, text: 'a', message_thread_id: 77 }).catch(e => e)))
  assert.equal(rule.used, 2)
  const r2 = fake.failNext('getMe', 500, 'Internal Server Error')
  r2.remove()
  assert.equal((await api.call('getMe')).is_bot, true)
})

test('fake: bot settings (commands per scope/language, descriptions, name, setMySettings) are stored and read back', async () => {
  const de = [{ command: 'hilfe', description: 'Hilfe' }, { command: 'status', description: 'Was läuft' }]
  await api.call('setMyCommands', { commands: de, language_code: 'de' })
  await api.call('setMyCommands', { commands: [{ command: 'help', description: 'Help' }] })
  assert.deepEqual(await api.call('getMyCommands', { language_code: 'de' }), de)
  assert.deepEqual((await api.call('getMyCommands')).map(c => c.command), ['help'])
  await rejectsKind(api.call('setMyCommands', { commands: [{ command: 'Hilfe!', description: 'x' }] }), 'bad_request')
  await api.call('setMyDescription', { description: 'Void Code auf PC-Büro' })
  assert.equal((await api.call('getMyDescription')).description, 'Void Code auf PC-Büro')
  await api.call('setMyShortDescription', { short_description: 'kurz' })
  assert.equal((await api.call('getMyShortDescription')).short_description, 'kurz')
  await rejectsKind(api.call('setMyShortDescription', { short_description: 'x'.repeat(121) }), 'bad_request')
  await api.call('setMyName', { name: 'Void Büro' })
  assert.equal((await api.call('getMe')).first_name, 'Void Büro')
  await api.call('setMySettings', { has_topics_enabled: true })
  assert.equal((await api.call('getMe')).has_topics_enabled, true)
})

test('fake: a revoked token answers 401; waitForCall times out with a useful message', async () => {
  fake.revokeToken()
  await rejectsKind(api.call('getMe'), 'unauthorized', { code: 401 })
  await assert.rejects(fake.waitForCall('sendVoice', { timeoutMs: 50 }), /no matching call/)
})

test('fake: a call is only seen once its params are read, so no test finds an empty one', async () => {
  const body = JSON.stringify({ chat_id: 1, text: 'slow' })
  const answered = new Promise((resolve, reject) => {
    const req = http.request(`${fake.baseUrl}/bot${fake.token}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': body.length } }, res => res.resume().on('end', resolve)).on('error', reject)
    req.write(body.slice(0, 5))
    setTimeout(() => req.end(body.slice(5)), 150)
  })
  await new Promise(resolve => setTimeout(resolve, 75))
  assert.deepEqual(fake.callsOf('sendMessage'), [])
  await answered
  assert.deepEqual(fake.callsOf('sendMessage').map(c => c.params.text), ['slow'])
})

test('fake: a request still in flight when reset() runs neither changes the new state nor wakes a later waitForCall', async () => {
  fake.inject({ method: 'sendMessage', delayMs: 150 })
  const stale = api.call('sendMessage', { chat_id: 1, text: 'from the last test' }).catch(e => e)
  await arrived('sendMessage')
  fake.reset()
  const late = fake.waitForCall('sendMessage', { timeoutMs: 400 }).then(() => 'woken', () => 'quiet')
  const err = await stale
  assert.ok(err instanceof TelegramError && err.kind === 'unclear', 'the stale request is cut, like a lost answer')
  assert.equal(await late, 'quiet')
  assert.equal(fake.sent(1).length, 0)
  assert.equal((await api.call('sendMessage', { chat_id: 1, text: 'fresh' })).message_id, 1)
})
