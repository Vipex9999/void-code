// In-process fake of the Telegram Bot API for the Telegram extension's tests. A real HTTP server on
// 127.0.0.1:<ephemeral port>, so the code under test runs its real fetch/multipart/long-poll paths:
// point the client at `fake.baseUrl` (or VOID_TELEGRAM_BASE_URL) with `fake.token`.
//
// It behaves like Telegram where the extension depends on it, and says so with Telegram's own texts:
//   - updates: a queue with update_id, offset confirmation (incl. negative offsets), limit, allowed_updates,
//     long poll that answers as soon as an update arrives, a newer getUpdates terminating the older one
//     with 409, and 409 while a webhook is set;
//   - messages: one message_id counter per chat shared by both directions, reply_to_message, topics
//     (message_thread_id, "message thread not found"), edits ("message is not modified"), deletes;
//   - HTML parse_mode checked like Telegram (unsupported tags, stray < or &, unknown entities), text/caption
//     length in UTF-16 after parsing, callback_data 1–64 bytes;
//   - callback queries answered once; files via getFile + /file/bot<token>/<path>, uploads via multipart;
//   - 401 for a wrong token, 404 for an unknown method, 403 for a blocked chat.
// And it lets a test misbehave on purpose (inject): any error (429 with retry_after, 409, 400 ...), a delay,
// a hang (client deadline), a "lost answer" (the call is applied, then the socket is cut), a raw body (HTML
// 502), each for N calls or for calls matching a predicate. An optional per-chat rate limit answers 429 by
// itself. Every request is logged in `fake.calls` (method, params, uploaded files with bytes and sha256,
// HTTP status, response), and `waitForCall` waits for one.
//
// Usage:
//   const fake = await startFakeBotApi()
//   const api = createBotApi({ token: fake.token, baseUrl: fake.baseUrl })
//   fake.pushMessage({ chatId: 42, text: '/start abc' })
//   ... await fake.close()
import http from 'node:http'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'

// Test tokens are joined at run time so no token-shaped string sits in the source (secret scanners flag those).
export const FAKE_TOKEN = ['123456789', 'AAFakeTokenForTestsOnly_abcdefghijkl'].join(':')

const MAX_TEXT = 4096
const MAX_CAPTION = 1024
const MAX_BODY_BYTES = 60 * 1024 * 1024
const UPLOAD_LIMIT = 50 * 1024 * 1024
const PHOTO_LIMIT = 10 * 1024 * 1024
const DOWNLOAD_LIMIT = 20 * 1024 * 1024
// Without allowed_updates Telegram sends every type except these three.
const OPT_IN_UPDATES = new Set(['chat_member', 'message_reaction', 'message_reaction_count'])

// Params Telegram reads as JSON when they arrive as form fields (multipart/urlencoded/query).
const JSON_FIELDS = new Set(['reply_markup', 'reply_parameters', 'entities', 'caption_entities', 'allowed_updates', 'commands', 'scope', 'media', 'link_preview_options', 'reaction', 'menu_button'])
const NUMBER_FIELDS = new Set(['chat_id', 'message_id', 'reply_to_message_id', 'message_thread_id', 'offset', 'limit', 'timeout', 'duration', 'width', 'height', 'cache_time', 'icon_color', 'user_id', 'from_chat_id'])
const BOOL_FIELDS = new Set(['disable_notification', 'protect_content', 'show_alert', 'drop_pending_updates', 'allow_sending_without_reply', 'is_big', 'disable_content_type_detection', 'has_spoiler', 'is_persistent'])

const TG_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 'ins', 's', 'strike', 'del', 'span', 'tg-spoiler', 'a', 'code', 'pre', 'blockquote', 'tg-emoji', 'tg-time'])
const CHAT_ACTIONS = new Set(['typing', 'upload_photo', 'record_video', 'upload_video', 'record_voice', 'upload_voice', 'upload_document', 'choose_sticker', 'find_location', 'record_video_note', 'upload_video_note'])

class ApiError extends Error {
  /** @param {number} code @param {string} description @param {object} [parameters] */
  constructor(code, description, parameters) {
    super(description)
    this.code = code
    this.description = description
    this.parameters = parameters
  }
}
const bad = description => new ApiError(400, `Bad Request: ${description}`)

const sleep = ms => new Promise(r => setTimeout(r, ms))
const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex')
const byteOffset = (s, i) => Buffer.byteLength(s.slice(0, i))

/**
 * Parses Telegram-flavoured HTML the way the Bot API does for parse_mode=HTML. Returns the visible text or
 * throws Telegram's "can't parse entities" error.
 * @param {string} html
 */
export function parseTelegramHtml(html) {
  const fail = why => {
    throw bad(`can't parse entities: ${why}`)
  }
  const stack = []
  let out = ''
  let i = 0
  while (i < html.length) {
    const ch = html[i]
    if (ch === '<') {
      const m = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[a-zA-Z-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*>/.exec(html.slice(i))
      if (!m) fail(`Unsupported start tag "" at byte offset ${byteOffset(html, i)}`)
      const [whole, closing, rawName, attrs] = m
      const name = rawName.toLowerCase()
      if (!TG_TAGS.has(name)) fail(`Unsupported start tag "${name}" at byte offset ${byteOffset(html, i)}`)
      if (closing) {
        const open = stack.pop()
        if (open !== name) fail(open ? `Unmatched end tag at byte offset ${byteOffset(html, i)}, expected "</${open}>", found "</${name}>"` : `Unexpected end tag at byte offset ${byteOffset(html, i)}`)
      } else {
        if (name === 'span' && !/class\s*=\s*["']?tg-spoiler/.test(attrs)) fail(`Tag "span" must have class "tg-spoiler" at byte offset ${byteOffset(html, i)}`)
        if (name === 'a' && !/href\s*=/.test(attrs)) {
          // Telegram accepts <a> without href and shows plain text; nothing to check.
        }
        stack.push(name)
      }
      i += whole.length
    } else if (ch === '&') {
      const m = /^&(lt|gt|amp|quot|#(\d{1,7})|#x([0-9a-fA-F]{1,6}));/.exec(html.slice(i))
      if (!m) {
        const named = /^&([a-zA-Z]+);/.exec(html.slice(i))
        if (named) fail(`Unsupported HTML entity "&${named[1]};" at byte offset ${byteOffset(html, i)}`)
        fail(`Can't find end of the entity starting at byte offset ${byteOffset(html, i)}`)
      }
      const map = { lt: '<', gt: '>', amp: '&', quot: '"' }
      if (map[m[1]]) out += map[m[1]]
      else out += String.fromCodePoint(m[2] ? Number(m[2]) : parseInt(m[3], 16))
      i += m[0].length
    } else if (ch === '>') {
      // Telegram tolerates a bare '>' in text.
      out += ch
      i++
    } else {
      out += ch
      i++
    }
  }
  if (stack.length) fail(`Can't find end tag corresponding to start tag "${stack[stack.length - 1]}"`)
  return out
}

/** Visible text and its length the way Telegram counts it (UTF-16 code units after parsing). */
function visibleText(text, parseMode) {
  if (typeof text !== 'string') return ''
  return parseMode && String(parseMode).toLowerCase() === 'html' ? parseTelegramHtml(text) : text
}

function validateMarkup(markup) {
  if (markup == null) return
  if (typeof markup !== 'object') throw bad("can't parse reply keyboard markup JSON object")
  if (markup.inline_keyboard) {
    if (!Array.isArray(markup.inline_keyboard) || markup.inline_keyboard.some(row => !Array.isArray(row))) throw bad('field "inline_keyboard" of the InlineKeyboardMarkup must be an Array of Arrays')
    for (const row of markup.inline_keyboard) {
      for (const button of row) {
        if (!button || typeof button.text !== 'string' || !button.text) throw bad('BUTTON_TEXT_EMPTY')
        if ('callback_data' in button) {
          const n = Buffer.byteLength(String(button.callback_data))
          if (n < 1 || n > 64) throw bad('BUTTON_DATA_INVALID')
        } else if (!['url', 'web_app', 'login_url', 'switch_inline_query', 'switch_inline_query_current_chat', 'copy_text', 'pay'].some(k => k in button)) {
          throw bad("can't find field \"callback_data\" or another button action")
        }
        if ('url' in button && !/^(https?|tg):\/\//i.test(String(button.url))) throw bad('BUTTON_URL_INVALID')
      }
    }
  }
}

function normalizeParams(raw) {
  const out = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== 'string') {
      out[k] = v
      continue
    }
    if (JSON_FIELDS.has(k)) {
      try {
        out[k] = JSON.parse(v)
      } catch {
        throw bad(`can't parse ${k} JSON object`)
      }
    } else if (NUMBER_FIELDS.has(k) && /^-?\d+$/.test(v)) out[k] = Number(v)
    else if (BOOL_FIELDS.has(k) && (v === 'true' || v === 'false')) out[k] = v === 'true'
    else out[k] = v
  }
  return out
}

/**
 * @typedef {object} InjectRule
 * @property {string|string[]} [method]     method name(s), '*' or omitted for all; 'download' for the file route
 * @property {(params: any) => boolean} [match]  only calls whose params match
 * @property {number} [times]   how many calls it affects (default 1, Infinity for all)
 * @property {number} [error_code]  answer with this Telegram error instead of handling the call
 * @property {string} [description]
 * @property {number} [retry_after]  for 429: parameters.retry_after
 * @property {object} [parameters]   extra ResponseParameters
 * @property {number} [delayMs]   wait before handling (a client deadline shorter than this = timeout before anything happened)
 * @property {boolean} [hang]     never answer (until the client gives up or the fake closes)
 * @property {boolean} [lose]     handle the call (message stored!), then cut the connection without an answer
 * @property {number} [delayResponseMs]  handle the call, then wait before answering (deadline after delivery)
 * @property {number} [status]    answer with this raw HTTP status and `body` (e.g. an HTML 502 from a proxy)
 * @property {string} [body]
 * @property {string} [contentType]
 * @property {boolean} [apply]    with `status`: handle the call first (default false)
 * @property {boolean} [chunked]  'download' only: stream the file without Content-Length
 */

export class FakeBotApi extends EventEmitter {
  /**
   * @param {{ token?: string, botUser?: object, firstUpdateId?: number, strictChats?: boolean,
   *   longPollScale?: number, longPollMaxMs?: number, chatRateLimit?: { max: number, perMs: number } | null,
   *   now?: () => number }} [opts]
   */
  constructor(opts = {}) {
    super()
    this.token = opts.token ?? FAKE_TOKEN
    const id = Number(String(this.token).split(':')[0]) || 777000001
    this.botUser = { id, is_bot: true, first_name: 'Void Test Bot', username: 'void_test_bot', can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false, has_main_web_app: false, has_topics_enabled: false, allows_users_to_create_topics: false, ...opts.botUser }
    /** Unknown chat ids are refused with "chat not found" instead of being created on first send. */
    this.strictChats = opts.strictChats ?? false
    /** Long-poll waits are `timeout` s × scale, capped at longPollMaxMs, so tests stay fast. */
    this.longPollScale = opts.longPollScale ?? 1
    this.longPollMaxMs = opts.longPollMaxMs ?? 5000
    /** Optional per-chat send limit answered with 429 like Telegram's ~1 msg/s. */
    this.chatRateLimit = opts.chatRateLimit ?? null
    this.now = opts.now ?? Date.now
    this.reset({ firstUpdateId: opts.firstUpdateId })
    this.server = null
    this.sockets = new Set()
    this.baseUrl = ''
  }

  /** Forget all state (chats, updates, calls, rules, files), keep the server running. */
  reset({ firstUpdateId = 1000 } = {}) {
    this._finishPoll(null, 'reset')
    this.nextUpdateId = firstUpdateId
    /** @type {any[]} updates not yet confirmed by an offset */
    this.queue = []
    /** Highest update_id confirmed by an offset (0 = none). */
    this.confirmedUpTo = 0
    this.allowedUpdates = null
    this.webhook = { url: '', secret_token: null, allowed_updates: null }
    /** @type {Map<number, any>} */
    this.chats = new Map()
    this.users = new Map()
    this.files = new Map()
    this.filesByPath = new Map()
    this.callbacks = new Map()
    this.nextCallbackId = 4_380_000_000_001n
    this.nextFileNo = 1
    this.commands = new Map()
    this.descriptions = new Map()
    this.shortDescriptions = new Map()
    this.names = new Map()
    this.mySettings = {}
    /** @type {any[]} */
    this.calls = []
    /** @type {any[]} */
    this.rules = []
    /** @type {any[]} every message the bot sent, with edits */
    this.sentLog = []
    this.rateWindows = new Map()
    this.poll = null
    this.seq = 0
    // Calls still in flight from before a reset (a delayed answer, a hung request) must not touch the new state
    // or wake a later test's waitForCall.
    this.epoch = (this.epoch ?? 0) + 1
  }

  async listen() {
    this.server = http.createServer((req, res) => {
      this._handle(req, res).catch(err => {
        if (!res.headersSent && !res.destroyed) this._json(res, 500, { ok: false, error_code: 500, description: `Internal Server Error: ${err?.message}` })
      })
    })
    this.server.on('connection', s => {
      this.sockets.add(s)
      s.on('close', () => this.sockets.delete(s))
    })
    await new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', resolve)
    })
    // A test file that forgets close() (or whose after-hook never runs because no test matched a
    // --test-name-pattern) must not hang the runner on an idle listening socket.
    this.server.unref()
    this.port = this.server.address().port
    this.baseUrl = `http://127.0.0.1:${this.port}`
    return this
  }

  async close() {
    this._finishPoll(null, 'closed')
    for (const s of this.sockets) s.destroy()
    if (this.server) await new Promise(r => this.server.close(() => r()))
    this.server = null
  }

  // ---------- misbehaviour ----------

  /** @param {InjectRule} rule @returns {{ remove(): void, readonly used: number }} */
  inject(rule) {
    const entry = { times: 1, ...rule, used: 0 }
    this.rules.push(entry)
    return {
      remove: () => {
        this.rules = this.rules.filter(r => r !== entry)
      },
      get used() {
        return entry.used
      },
    }
  }

  /** The next `times` calls of `method` fail with this Telegram error. */
  failNext(method, error_code, description, extra = {}) {
    return this.inject({ method, error_code, description, ...extra })
  }

  /** 429 with retry_after for the next `times` calls of `method` (default all sends). */
  flood(retryAfter, { method = ['sendMessage', 'sendDocument', 'sendPhoto', 'sendVoice', 'sendAudio', 'editMessageText'], times = 1, match } = {}) {
    return this.inject({ method, match, times, error_code: 429, description: `Too Many Requests: retry after ${retryAfter}`, retry_after: retryAfter })
  }

  /** getUpdates answers 409 like when another poller holds the bot. */
  conflict({ times = Infinity } = {}) {
    return this.inject({ method: 'getUpdates', times, error_code: 409, description: 'Conflict: terminated by other getUpdates request; make sure that only one bot instance is running' })
  }

  /** The user blocks (or unblocks) the bot: sends answer 403. */
  blockChat(chatId, blocked = true) {
    this._chat(chatId).blocked = blocked
  }

  /** The user deleted a topic: sends to it answer "message thread not found". */
  deleteTopic(chatId, threadId) {
    this._chat(chatId).topics.delete(Number(threadId))
  }

  addTopic(chatId, name = 'Topic') {
    const chat = this._chat(chatId)
    const threadId = chat.nextMessageId++
    chat.topics.set(threadId, { message_thread_id: threadId, name })
    return threadId
  }

  /** The download link for a file stops working (Telegram keeps them ≥ 1 h). */
  expireFile(fileId) {
    const f = this.files.get(fileId)
    if (f) f.expired = true
  }

  /** A callback query older than Telegram's answer window. */
  expireCallback(id) {
    const cb = this.callbacks.get(String(id))
    if (cb) cb.expired = true
  }

  /** Simulates /revoke in BotFather: the old token now answers 401. */
  revokeToken(newToken = ['123456789', 'AARevokedReplacement_abcdefghijklmnopq'].join(':')) {
    this.token = newToken
  }

  // ---------- user side: what the user (or Telegram) does ----------

  /** @param {number} userId */
  user(userId, extra = {}) {
    const id = Number(userId)
    if (!this.users.has(id)) this.users.set(id, { id, is_bot: false, first_name: `User${id}`, language_code: 'de', ...extra })
    else Object.assign(this.users.get(id), extra)
    return this.users.get(id)
  }

  /** Adds a raw update (anything after update_id) and wakes a waiting long poll. */
  pushUpdate(update) {
    const full = { update_id: this.nextUpdateId++, ...update }
    this.queue.push(full)
    this.emit('update', full)
    this._wakePoll()
    return full
  }

  /**
   * The user sends a message.
   * @param {{ chatId: number, fromId?: number, text?: string, caption?: string, replyTo?: number, threadId?: number,
   *   chatType?: 'private'|'group'|'supergroup'|'channel', date?: number, entities?: any[], forwardOrigin?: object,
   *   document?: object, voice?: object, photo?: object[], audio?: object, video?: object, video_note?: object,
   *   sticker?: object, location?: object, contact?: object, from?: object, edited?: boolean }} m
   */
  pushMessage(m) {
    const message = this._userMessage(m)
    return this.pushUpdate({ message })
  }

  /** The user edits an earlier message (edited_message update). */
  pushEditedMessage({ chatId, messageId, text }) {
    const chat = this._chat(chatId)
    const msg = chat.messages.get(Number(messageId))
    if (!msg) throw new Error(`fake: no message ${messageId} in chat ${chatId}`)
    msg.text = text
    msg.edit_date = this._date()
    return this.pushUpdate({ edited_message: structuredClone(msg) })
  }

  /** The user taps an inline button. Returns the update; the query id is `update.callback_query.id`. */
  pushCallback({ chatId, fromId = chatId, messageId, data, inaccessible = false }) {
    const chat = this._chat(chatId)
    const msg = chat.messages.get(Number(messageId))
    const id = String(this.nextCallbackId++)
    this.callbacks.set(id, { id, answered: false, answer: null, expired: false })
    const message = msg && !inaccessible && !msg._deleted ? this._public(msg) : { chat: this._chatObj(chat), message_id: Number(messageId), date: 0 }
    return this.pushUpdate({ callback_query: { id, from: this.user(fromId), message, chat_instance: `ci${chat.id}`, data } })
  }

  /** Registers a file Telegram can hand out via getFile. `size` may claim more than `data` (big-file tests). */
  addFile(data = Buffer.alloc(0), { fileName, mimeType, size, kind = 'documents', ext } = {}) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data)
    const no = this.nextFileNo++
    const file_id = `BQACAgIAAx${crypto.randomBytes(12).toString('base64url')}${no}`
    const file_unique_id = `AgAD${no}`
    const extension = ext ?? (fileName?.includes('.') ? fileName.split('.').pop() : kind === 'voice' ? 'oga' : kind === 'photos' ? 'jpg' : 'bin')
    const file_path = `${kind}/file_${no}.${extension}`
    const rec = { file_id, file_unique_id, file_size: size ?? buf.length, file_path, data: buf, fileName, mimeType, expired: false }
    this.files.set(file_id, rec)
    this.filesByPath.set(file_path, rec)
    return { file_id, file_unique_id, file_size: rec.file_size, file_path }
  }

  pushDocument({ chatId, data, fileName = 'file.txt', mimeType = 'text/plain', size, caption, ...rest }) {
    const f = this.addFile(data, { fileName, mimeType, size, kind: 'documents' })
    return this.pushMessage({ chatId, caption, ...rest, document: { file_name: fileName, mime_type: mimeType, file_id: f.file_id, file_unique_id: f.file_unique_id, file_size: f.file_size } })
  }

  pushVoice({ chatId, data, duration = 3, mimeType = 'audio/ogg', size, ...rest }) {
    const f = this.addFile(data, { mimeType, size, kind: 'voice', ext: 'oga' })
    return this.pushMessage({ chatId, ...rest, voice: { duration, mime_type: mimeType, file_id: f.file_id, file_unique_id: f.file_unique_id, file_size: f.file_size } })
  }

  pushPhoto({ chatId, data, width = 1280, height = 720, size, caption, ...rest }) {
    const thumb = this.addFile(Buffer.from(data ?? '').subarray(0, 16), { kind: 'photos', ext: 'jpg' })
    const full = this.addFile(data, { size, kind: 'photos', ext: 'jpg' })
    const photo = [
      { file_id: thumb.file_id, file_unique_id: thumb.file_unique_id, file_size: thumb.file_size, width: 90, height: Math.round((90 * height) / width) },
      { file_id: full.file_id, file_unique_id: full.file_unique_id, file_size: full.file_size, width, height },
    ]
    return this.pushMessage({ chatId, caption, ...rest, photo })
  }

  // ---------- inspection ----------

  callsOf(method) {
    return this.calls.filter(c => c.method === method)
  }

  lastCall(method) {
    return this.callsOf(method).at(-1)
  }

  /**
   * Resolves with the first finished call (already logged at index ≥ `since`, or future) that matches.
   * @param {string|((call: any) => boolean)} matcher method name or predicate
   * @param {{ timeoutMs?: number, since?: number }} [opts]
   */
  waitForCall(matcher, { timeoutMs = 3000, since = 0 } = {}) {
    const test = typeof matcher === 'function' ? matcher : c => c.method === matcher
    const found = this.calls.slice(since).find(c => c.done && test(c))
    if (found) return Promise.resolve(found)
    return new Promise((resolve, reject) => {
      const onCall = c => {
        if (!test(c)) return
        clearTimeout(timer)
        this.off('call', onCall)
        resolve(c)
      }
      const timer = setTimeout(() => {
        this.off('call', onCall)
        reject(new Error(`fake bot api: no matching call within ${timeoutMs} ms (calls so far: ${this.calls.map(c => c.method).join(', ') || 'none'})`))
      }, timeoutMs)
      this.on('call', onCall)
    })
  }

  /** Messages the bot sent (latest state after edits), optionally for one chat. */
  sent(chatId) {
    return this.sentLog.filter(s => chatId == null || s.chatId === Number(chatId))
  }

  /** One stored message (either direction), Telegram-shaped. */
  message(chatId, messageId) {
    const msg = this.chats.get(Number(chatId))?.messages.get(Number(messageId))
    return msg ? this._public(msg) : null
  }

  /** Updates not yet confirmed by an offset. */
  pendingUpdates() {
    return [...this.queue]
  }

  callbackAnswer(id) {
    return this.callbacks.get(String(id))?.answer ?? null
  }

  // ---------- HTTP ----------

  _emitCall(call) {
    if (call.epoch === this.epoch) this.emit('call', call)
  }

  // True (and the connection cut) when reset() ran while this request waited.
  _stale(call, res) {
    if (call.epoch === this.epoch) return false
    res.socket?.destroy()
    return true
  }

  _json(res, status, body) {
    const text = JSON.stringify(body)
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
    res.end(text)
  }

  _takeRule(method, params) {
    for (const rule of this.rules) {
      if (rule.used >= rule.times) continue
      const methods = rule.method == null || rule.method === '*' ? null : [rule.method].flat()
      if (methods && !methods.includes(method)) continue
      if (rule.match && !rule.match(params)) continue
      rule.used++
      return rule
    }
    return null
  }

  async _readBody(req) {
    const chunks = []
    let n = 0
    for await (const c of req) {
      n += c.length
      if (n > MAX_BODY_BYTES) throw new ApiError(413, 'Request Entity Too Large')
      chunks.push(c)
    }
    return Buffer.concat(chunks)
  }

  async _params(req, url) {
    const raw = Object.fromEntries(url.searchParams)
    const files = {}
    const type = String(req.headers['content-type'] ?? '')
    const body = await this._readBody(req)
    if (body.length) {
      if (type.startsWith('application/json')) {
        let parsed
        try {
          parsed = JSON.parse(body.toString('utf8'))
        } catch {
          throw bad("can't parse JSON object")
        }
        Object.assign(raw, parsed)
      } else if (type.startsWith('multipart/form-data')) {
        // Node's fetch Response parses multipart for us: the same parser family the client used to build it.
        const form = await new Response(body, { headers: { 'content-type': type } }).formData()
        for (const [k, v] of form) {
          if (typeof v === 'string') raw[k] = v
          else {
            const data = Buffer.from(await v.arrayBuffer())
            files[k] = { field: k, filename: v.name, contentType: v.type, size: data.length, sha256: sha256(data), data }
          }
        }
      } else if (type.startsWith('application/x-www-form-urlencoded')) {
        Object.assign(raw, Object.fromEntries(new URLSearchParams(body.toString('utf8'))))
      }
    }
    return { params: normalizeParams(raw), files }
  }

  async _handle(req, res) {
    const url = new URL(req.url, 'http://fake')
    const fileRoute = /^\/file\/bot([^/]+)\/(.+)$/.exec(url.pathname)
    if (fileRoute) return this._download(req, res, decodeURIComponent(fileRoute[1]), fileRoute[2].split('/').map(decodeURIComponent).join('/'))
    const m = /^\/bot([^/]+)\/([A-Za-z]+)$/.exec(url.pathname)
    if (!m) return this._json(res, 404, { ok: false, error_code: 404, description: 'Not Found' })
    const [, token, method] = m
    const call = { seq: this.seq++, method, params: {}, files: {}, at: this.now(), status: null, response: null, done: false, injected: null, lost: false, hung: false, epoch: this.epoch }
    const finish = (status, body) => {
      call.status = status
      call.response = body
      call.done = true
      if (!res.destroyed) this._json(res, status, body)
      this._emitCall(call)
    }
    let parsed
    try {
      parsed = await this._params(req, url)
      if (this._stale(call, res)) return
    } catch (err) {
      // A client that went away while a test ended: not a call of the next one.
      if (call.epoch === this.epoch) this.calls.push(call)
      if (err instanceof ApiError) return finish(err.code, { ok: false, error_code: err.code, description: err.description })
      throw err
    }
    call.params = parsed.params
    call.files = parsed.files
    // Not before: reading an upload takes a moment, and a test that polls would find a call without its params.
    this.calls.push(call)
    if (decodeURIComponent(token) !== this.token) return finish(401, { ok: false, error_code: 401, description: 'Unauthorized' })

    const rule = this._takeRule(method, call.params)
    call.injected = rule
    if (rule?.delayMs) await sleep(rule.delayMs)
    if (this._stale(call, res)) return
    if (rule?.hang) {
      call.hung = true
      call.done = true
      this._emitCall(call)
      return // the socket stays open until the client gives up or the fake closes
    }
    if (rule?.error_code) {
      const parameters = { ...rule.parameters, ...(rule.retry_after != null ? { retry_after: rule.retry_after } : {}) }
      return finish(rule.error_code, { ok: false, error_code: rule.error_code, description: rule.description ?? `Error ${rule.error_code}`, ...(Object.keys(parameters).length ? { parameters } : {}) })
    }
    if (rule?.status && !rule.apply) return this._raw(res, call, rule)

    let status = 200
    let body
    try {
      const handler = this[`m_${method}`]
      if (typeof handler !== 'function') throw new ApiError(404, 'Not Found')
      const result = await handler.call(this, call.params, call.files, { res, call })
      if (this._stale(call, res)) return
      body = { ok: true, result }
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      status = err.code
      body = { ok: false, error_code: err.code, description: err.description, ...(err.parameters ? { parameters: err.parameters } : {}) }
    }
    if (rule?.lose) {
      // Applied, but the answer never arrives: the classic "did my message go out?" case.
      call.lost = true
      call.status = status
      call.response = body
      call.done = true
      res.socket?.destroy()
      this._emitCall(call)
      return
    }
    if (rule?.delayResponseMs) await sleep(rule.delayResponseMs)
    if (rule?.status) return this._raw(res, call, rule)
    finish(status, body)
  }

  _raw(res, call, rule) {
    const body = rule.body ?? '<html><body><h1>502 Bad Gateway</h1></body></html>'
    call.status = rule.status
    call.response = body
    call.done = true
    if (!res.destroyed) {
      res.writeHead(rule.status, { 'content-type': rule.contentType ?? 'text/html', 'content-length': Buffer.byteLength(body) })
      res.end(body)
    }
    this._emitCall(call)
  }

  async _download(req, res, token, filePath) {
    const call = { seq: this.seq++, method: 'download', params: { file_path: filePath }, files: {}, at: this.now(), status: null, response: null, done: false, injected: null, lost: false, hung: false, epoch: this.epoch }
    this.calls.push(call)
    const end = (status, body, headers = { 'content-type': 'application/json' }) => {
      call.status = status
      call.response = Buffer.isBuffer(body) ? `<${body.length} bytes>` : body
      call.done = true
      if (!res.destroyed) {
        res.writeHead(status, { ...headers, 'content-length': Buffer.byteLength(body) })
        res.end(body)
      }
      this._emitCall(call)
    }
    if (token !== this.token) return end(404, JSON.stringify({ ok: false, error_code: 404, description: 'Not Found' }))
    const rule = this._takeRule('download', call.params)
    call.injected = rule
    if (rule?.delayMs) await sleep(rule.delayMs)
    if (this._stale(call, res)) return
    if (rule?.hang) {
      call.hung = true
      call.done = true
      this._emitCall(call)
      return
    }
    if (rule?.error_code) return end(rule.error_code, JSON.stringify({ ok: false, error_code: rule.error_code, description: rule.description ?? `Error ${rule.error_code}` }))
    if (rule?.status) return end(rule.status, rule.body ?? '', { 'content-type': rule.contentType ?? 'text/html' })
    const rec = this.filesByPath.get(filePath)
    if (!rec || rec.expired) return end(404, JSON.stringify({ ok: false, error_code: 404, description: 'Not Found' }))
    if (rule?.lose) {
      // Half the bytes, then the connection drops.
      call.lost = true
      call.done = true
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': rec.data.length })
      res.write(rec.data.subarray(0, Math.floor(rec.data.length / 2)))
      setImmediate(() => res.socket?.destroy())
      this._emitCall(call)
      return
    }
    if (rule?.chunked) {
      // No Content-Length, bytes in pieces: the client can only enforce its limit while reading.
      call.status = 200
      call.response = `<${rec.data.length} bytes, chunked>`
      call.done = true
      res.writeHead(200, { 'content-type': rec.mimeType ?? 'application/octet-stream' })
      for (let i = 0; i < rec.data.length; i += 1024) {
        if (res.destroyed) break
        res.write(rec.data.subarray(i, i + 1024))
        await sleep(1)
      }
      if (!res.destroyed) res.end()
      this._emitCall(call)
      return
    }
    end(200, rec.data, { 'content-type': rec.mimeType ?? 'application/octet-stream' })
  }

  // ---------- chats and messages ----------

  _date() {
    return Math.floor(this.now() / 1000)
  }

  _chat(chatId, type = 'private') {
    const id = Number(chatId)
    if (!Number.isFinite(id)) throw bad('chat not found')
    let chat = this.chats.get(id)
    if (!chat) {
      chat = { id, type, nextMessageId: 1, messages: new Map(), topics: new Map(), blocked: false }
      this.chats.set(id, chat)
    }
    return chat
  }

  _chatObj(chat) {
    if (chat.type === 'private') {
      const u = this.user(chat.id)
      return { id: chat.id, type: 'private', first_name: u.first_name, ...(u.username ? { username: u.username } : {}) }
    }
    return { id: chat.id, type: chat.type, title: `Chat ${chat.id}` }
  }

  // Telegram-shaped copy without the fake's bookkeeping fields.
  _public(msg) {
    const { _deleted, _source, ...rest } = msg
    return structuredClone(rest)
  }

  _replyTarget(chat, params) {
    const rp = params.reply_parameters ?? (params.reply_to_message_id ? { message_id: params.reply_to_message_id, allow_sending_without_reply: params.allow_sending_without_reply } : null)
    if (!rp) return null
    const target = chat.messages.get(Number(rp.message_id))
    if (!target || target._deleted) {
      if (rp.allow_sending_without_reply) return null
      throw bad('message to be replied not found')
    }
    const { reply_to_message, ...flat } = this._public(target) // Telegram does not nest replies further
    return flat
  }

  _userMessage(m) {
    const chat = this._chat(m.chatId, m.chatType ?? 'private')
    const from = m.from ?? this.user(m.fromId ?? m.chatId)
    const msg = { message_id: chat.nextMessageId++, from, chat: this._chatObj(chat), date: m.date ?? this._date() }
    if (m.threadId != null) {
      msg.message_thread_id = Number(m.threadId)
      msg.is_topic_message = true
    }
    if (m.replyTo != null) {
      const target = chat.messages.get(Number(m.replyTo))
      if (target) {
        const { reply_to_message, ...flat } = this._public(target)
        msg.reply_to_message = flat
      }
    }
    if (m.forwardOrigin) msg.forward_origin = m.forwardOrigin
    if (m.text != null) {
      msg.text = m.text
      const entities = m.entities ?? (/^\/[A-Za-z0-9_]+(@\w+)?/.test(m.text) ? [{ type: 'bot_command', offset: 0, length: /^\/[A-Za-z0-9_]+(@\w+)?/.exec(m.text)[0].length }] : undefined)
      if (entities) msg.entities = entities
    }
    for (const k of ['document', 'voice', 'photo', 'audio', 'video', 'video_note', 'sticker', 'location', 'contact']) if (m[k]) msg[k] = m[k]
    if (m.caption != null) msg.caption = m.caption
    chat.messages.set(msg.message_id, msg)
    return structuredClone(msg)
  }

  _chatForSend(params) {
    if (params.chat_id == null || params.chat_id === '') throw bad('chat_id is empty')
    const id = Number(params.chat_id)
    if (!Number.isFinite(id)) throw bad('chat not found')
    if (this.strictChats && !this.chats.has(id)) throw bad('chat not found')
    const chat = this._chat(id)
    if (chat.blocked) throw new ApiError(403, 'Forbidden: bot was blocked by the user')
    if (params.message_thread_id != null && params.message_thread_id !== 0 && !chat.topics.has(Number(params.message_thread_id))) throw bad('message thread not found')
    return chat
  }

  _checkRate(chat) {
    if (!this.chatRateLimit) return
    const { max, perMs } = this.chatRateLimit
    const now = this.now()
    const window = (this.rateWindows.get(chat.id) ?? []).filter(t => now - t < perMs)
    if (window.length >= max) {
      const retry = Math.max(1, Math.ceil((window[0] + perMs - now) / 1000))
      this.rateWindows.set(chat.id, window)
      throw new ApiError(429, `Too Many Requests: retry after ${retry}`, { retry_after: retry })
    }
    window.push(now)
    this.rateWindows.set(chat.id, window)
  }

  _botMessage(chat, params, content, method) {
    const msg = { message_id: chat.nextMessageId++, from: { id: this.botUser.id, is_bot: true, first_name: this.botUser.first_name, username: this.botUser.username }, chat: this._chatObj(chat), date: this._date(), ...content }
    if (params.message_thread_id) {
      msg.message_thread_id = Number(params.message_thread_id)
      msg.is_topic_message = true
    }
    const reply = this._replyTarget(chat, params)
    if (reply) msg.reply_to_message = reply
    if (params.reply_markup?.inline_keyboard) msg.reply_markup = { inline_keyboard: params.reply_markup.inline_keyboard }
    msg._source = { method, params }
    chat.messages.set(msg.message_id, msg)
    this.sentLog.push({ chatId: chat.id, message_id: msg.message_id, method, params: structuredClone(params), text: params.text ?? params.caption ?? null, plain: msg.text ?? msg.caption ?? null, reply_markup: params.reply_markup ?? null, disable_notification: Boolean(params.disable_notification), message_thread_id: params.message_thread_id ?? null, edits: [], deleted: false, at: this.now() })
    return this._public(msg)
  }

  _ownMessage(params, what) {
    const chat = this.chats.get(Number(params.chat_id))
    if (params.inline_message_id) throw bad('inline messages are not supported by the fake')
    const msg = chat?.messages.get(Number(params.message_id))
    if (!msg || msg._deleted) throw bad(`message to ${what} not found`)
    if (msg.from?.id !== this.botUser.id) throw bad(`message can't be ${what === 'edit' ? 'edited' : 'deleted'}`)
    return { chat, msg }
  }

  _logEdit(chat, msg, params) {
    const entry = this.sentLog.find(s => s.chatId === chat.id && s.message_id === msg.message_id)
    if (!entry) return
    entry.edits.push(structuredClone(params))
    if (params.text != null) {
      entry.text = params.text
      entry.plain = msg.text
    }
    if (params.caption != null) {
      entry.text = params.caption
      entry.plain = msg.caption
    }
    if ('reply_markup' in params || params.text != null || params.caption != null) entry.reply_markup = params.reply_markup ?? null
  }

  _checkText(text, parseMode, { caption = false } = {}) {
    if (!caption && (typeof text !== 'string' || text === '')) throw bad('message text is empty')
    const plain = visibleText(text ?? '', parseMode)
    if (!caption && !plain.trim()) throw bad('message text is empty')
    if (plain.length > (caption ? MAX_CAPTION : MAX_TEXT)) throw bad(caption ? 'message caption is too long' : 'message is too long')
    return plain
  }

  _mediaInput(params, files, field, method) {
    const upload = files[field]
    const value = params[field]
    if (upload) {
      const limit = method === 'sendPhoto' ? PHOTO_LIMIT : UPLOAD_LIMIT
      if (upload.size > UPLOAD_LIMIT) throw new ApiError(413, 'Request Entity Too Large')
      if (upload.size > limit) throw bad('PHOTO_SAVE_FILE_INVALID')
      if (upload.size === 0) throw bad('file must be non-empty')
      const kind = { sendPhoto: 'photos', sendVoice: 'voice', sendAudio: 'music', sendVideo: 'videos' }[method] ?? 'documents'
      return { ...this.addFile(upload.data, { fileName: upload.filename, mimeType: upload.contentType, kind }), fileName: upload.filename, mimeType: upload.contentType || undefined }
    }
    if (typeof value === 'string' && value) {
      const known = this.files.get(value)
      if (known) return { file_id: known.file_id, file_unique_id: known.file_unique_id, file_size: known.file_size, fileName: known.fileName, mimeType: known.mimeType }
      if (value.startsWith('attach://')) throw bad(`file "${value}" not found in the request`)
      if (/^https?:\/\//.test(value)) return { ...this.addFile(Buffer.alloc(0), { kind: 'documents' }), fileName: value.split('/').pop() }
      throw bad('wrong file identifier/HTTP URL specified')
    }
    throw bad(`there is no ${field} in the request`)
  }

  _sendMedia(params, files, field, method, shape) {
    const chat = this._chatForSend(params)
    const caption = params.caption != null ? this._checkText(params.caption, params.parse_mode, { caption: true }) : null
    validateMarkup(params.reply_markup)
    this._replyTarget(chat, params)
    this._checkRate(chat)
    const input = this._mediaInput(params, files, field, method)
    const content = shape(input)
    if (caption != null) content.caption = caption
    return this._botMessage(chat, params, content, method)
  }

  _wakePoll() {
    if (this.poll) this.poll.wake()
  }

  _finishPoll(_value, reason) {
    if (this.poll) this.poll.wake(reason)
  }

  // Updates the current settings allow; types they exclude are dropped (Telegram never creates them).
  _deliverable(limit) {
    const allowed = this.allowedUpdates
    const ok = u => {
      const type = Object.keys(u).find(k => k !== 'update_id')
      return allowed && allowed.length ? allowed.includes(type) : !OPT_IN_UPDATES.has(type)
    }
    this.queue = this.queue.filter(ok)
    return this.queue.slice(0, limit).map(u => structuredClone(u))
  }

  _confirm(offset) {
    if (offset == null || offset === 0) return
    if (offset < 0) {
      // -N: only the last N updates stay; everything before them is forgotten.
      const keep = this.queue.slice(offset)
      const dropped = this.queue.slice(0, this.queue.length + offset)
      if (dropped.length) this.confirmedUpTo = Math.max(this.confirmedUpTo, dropped.at(-1).update_id)
      this.queue = keep
      return
    }
    const before = this.queue.length
    this.queue = this.queue.filter(u => u.update_id >= offset)
    if (before !== this.queue.length || offset - 1 > this.confirmedUpTo) this.confirmedUpTo = Math.max(this.confirmedUpTo, offset - 1)
  }

  // ---------- methods ----------

  m_getMe() {
    return { ...this.botUser }
  }

  m_logOut() {
    return true
  }

  m_close() {
    return true
  }

  async m_getUpdates(params, _files, { res }) {
    if (this.webhook.url) throw new ApiError(409, "Conflict: can't use getUpdates method while webhook is active; use deleteWebhook to delete the webhook first")
    // A newer getUpdates terminates the one still waiting, like on Telegram (that one sees 409).
    if (this.poll) this.poll.wake('terminated')
    this._confirm(params.offset)
    if (Array.isArray(params.allowed_updates)) this.allowedUpdates = params.allowed_updates
    const limit = Math.min(100, Math.max(1, Number(params.limit) || 100))
    let updates = this._deliverable(limit)
    const timeoutS = Math.max(0, Number(params.timeout) || 0)
    if (updates.length || timeoutS === 0) return updates

    const waitMs = Math.min(this.longPollMaxMs, timeoutS * 1000 * this.longPollScale)
    const reason = await new Promise(resolve => {
      const poll = {
        wake: why => {
          clearTimeout(timer)
          if (this.poll === poll) this.poll = null
          res.off('close', onClose)
          resolve(why ?? 'update')
        },
      }
      const timer = setTimeout(() => poll.wake('timeout'), waitMs)
      const onClose = () => poll.wake('client-gone')
      res.on('close', onClose)
      this.poll = poll
    })
    if (reason === 'terminated' && this.webhook.url) throw new ApiError(409, "Conflict: can't use getUpdates method while webhook is active; use deleteWebhook to delete the webhook first")
    if (reason === 'terminated') throw new ApiError(409, 'Conflict: terminated by other getUpdates request; make sure that only one bot instance is running')
    if (reason === 'client-gone' || reason === 'closed' || reason === 'reset') return []
    updates = this._deliverable(limit)
    return updates
  }

  m_setWebhook(params) {
    if (!params.url) return this.m_deleteWebhook({})
    if (!/^https:\/\//.test(params.url)) throw bad('bad webhook: An HTTPS URL must be provided for webhook')
    this.webhook = { url: params.url, secret_token: params.secret_token ?? null, allowed_updates: params.allowed_updates ?? null }
    this._finishPoll(null, 'terminated')
    return true
  }

  m_deleteWebhook(params) {
    this.webhook = { url: '', secret_token: null, allowed_updates: null }
    if (params.drop_pending_updates) {
      if (this.queue.length) this.confirmedUpTo = Math.max(this.confirmedUpTo, this.queue.at(-1).update_id)
      this.queue = []
    }
    return true
  }

  m_getWebhookInfo() {
    return { url: this.webhook.url, has_custom_certificate: false, pending_update_count: this.queue.length, ...(this.webhook.allowed_updates ? { allowed_updates: this.webhook.allowed_updates } : {}) }
  }

  m_getChat(params) {
    const chat = this.chats.get(Number(params.chat_id))
    if (!chat) throw bad('chat not found')
    // As Telegram: the most recent pinned message, unless it was deleted (clearing the chat removes it).
    const pinned = chat.pinned != null ? chat.messages.get(Number(chat.pinned)) : null
    return { ...this._chatObj(chat), ...(pinned && !pinned._deleted ? { pinned_message: this._public(pinned) } : {}) }
  }

  /** The user clears the chat for both sides: every message is gone, so is the pin. */
  clearChat(chatId) {
    const chat = this._chat(chatId)
    for (const msg of chat.messages.values()) msg._deleted = true
    chat.pinned = null
  }

  m_sendMessage(params) {
    const chat = this._chatForSend(params)
    const plain = this._checkText(params.text, params.parse_mode)
    validateMarkup(params.reply_markup)
    this._replyTarget(chat, params) // fail before counting it against the rate
    this._checkRate(chat)
    return this._botMessage(chat, params, { text: plain }, 'sendMessage')
  }

  m_sendDocument(params, files) {
    return this._sendMedia(params, files, 'document', 'sendDocument', f => ({ document: { file_id: f.file_id, file_unique_id: f.file_unique_id, file_size: f.file_size, ...(f.fileName ? { file_name: f.fileName } : {}), ...(f.mimeType ? { mime_type: f.mimeType } : {}) } }))
  }

  m_sendPhoto(params, files) {
    return this._sendMedia(params, files, 'photo', 'sendPhoto', f => ({ photo: [{ file_id: f.file_id, file_unique_id: f.file_unique_id, file_size: f.file_size, width: 1280, height: 720 }] }))
  }

  m_sendVoice(params, files) {
    return this._sendMedia(params, files, 'voice', 'sendVoice', f => ({ voice: { file_id: f.file_id, file_unique_id: f.file_unique_id, file_size: f.file_size, duration: Number(params.duration) || 0, mime_type: f.mimeType ?? 'audio/ogg' } }))
  }

  m_sendAudio(params, files) {
    return this._sendMedia(params, files, 'audio', 'sendAudio', f => ({ audio: { file_id: f.file_id, file_unique_id: f.file_unique_id, file_size: f.file_size, duration: Number(params.duration) || 0, ...(f.fileName ? { file_name: f.fileName } : {}), mime_type: f.mimeType ?? 'audio/mpeg' } }))
  }

  m_editMessageText(params) {
    const { chat, msg } = this._ownMessage(params, 'edit')
    if (msg.text === undefined) throw bad('there is no text in the message to edit')
    const plain = this._checkText(params.text, params.parse_mode)
    validateMarkup(params.reply_markup)
    const src = msg._source?.params ?? {}
    const sameText = msg.text === plain && (src.parse_mode ?? null) === (params.parse_mode ?? null)
    const sameMarkup = JSON.stringify(msg.reply_markup ?? null) === JSON.stringify(params.reply_markup?.inline_keyboard ? { inline_keyboard: params.reply_markup.inline_keyboard } : null)
    if (sameText && sameMarkup) throw bad('message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message')
    msg.text = plain
    if (params.reply_markup?.inline_keyboard) msg.reply_markup = { inline_keyboard: params.reply_markup.inline_keyboard }
    else delete msg.reply_markup
    msg.edit_date = this._date()
    msg._source = { method: 'editMessageText', params }
    this._logEdit(chat, msg, params)
    return this._public(msg)
  }

  m_editMessageCaption(params) {
    const { chat, msg } = this._ownMessage(params, 'edit')
    if (msg.text !== undefined) throw bad('there is no caption in the message to edit')
    const plain = this._checkText(params.caption ?? '', params.parse_mode, { caption: true })
    validateMarkup(params.reply_markup)
    if (msg.caption === plain && JSON.stringify(msg.reply_markup ?? null) === JSON.stringify(params.reply_markup ?? null)) throw bad('message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message')
    msg.caption = plain
    if (params.reply_markup?.inline_keyboard) msg.reply_markup = { inline_keyboard: params.reply_markup.inline_keyboard }
    else delete msg.reply_markup
    msg.edit_date = this._date()
    this._logEdit(chat, msg, params)
    return this._public(msg)
  }

  m_editMessageReplyMarkup(params) {
    const { chat, msg } = this._ownMessage(params, 'edit')
    validateMarkup(params.reply_markup)
    const next = params.reply_markup?.inline_keyboard ? { inline_keyboard: params.reply_markup.inline_keyboard } : null
    if (JSON.stringify(msg.reply_markup ?? null) === JSON.stringify(next)) throw bad('message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message')
    if (next) msg.reply_markup = next
    else delete msg.reply_markup
    msg.edit_date = this._date()
    this._logEdit(chat, msg, { reply_markup: params.reply_markup ?? null })
    return this._public(msg)
  }

  /** Pins a message of the chat (the pin bar, A4); private chats allow it for bots. `chat.pinned` holds the id. */
  m_pinChatMessage(params) {
    const chat = this.chats.get(Number(params.chat_id))
    const msg = chat?.messages.get(Number(params.message_id))
    if (!msg || msg._deleted) throw bad('message to pin not found')
    chat.pinned = msg.message_id
    return true
  }

  m_unpinChatMessage(params) {
    const chat = this.chats.get(Number(params.chat_id))
    if (!chat) throw bad('chat not found')
    if (params.message_id == null || Number(params.message_id) === chat.pinned) chat.pinned = null
    return true
  }

  m_deleteMessage(params) {
    const chat = this.chats.get(Number(params.chat_id))
    const msg = chat?.messages.get(Number(params.message_id))
    // In private chats a bot may delete the user's messages too.
    if (!msg || msg._deleted) throw bad('message to delete not found')
    msg._deleted = true
    const entry = this.sentLog.find(s => s.chatId === chat.id && s.message_id === msg.message_id)
    if (entry) entry.deleted = true
    return true
  }

  m_answerCallbackQuery(params) {
    const cb = this.callbacks.get(String(params.callback_query_id))
    if (!cb || cb.answered || cb.expired) throw bad('query is too old and response timeout expired or query ID is invalid')
    if (params.text != null && String(params.text).length > 200) throw bad('MESSAGE_TOO_LONG')
    cb.answered = true
    cb.answer = { text: params.text ?? null, show_alert: Boolean(params.show_alert), url: params.url ?? null, cache_time: params.cache_time ?? 0 }
    return true
  }

  m_sendChatAction(params) {
    this._chatForSend(params)
    if (!CHAT_ACTIONS.has(params.action)) throw bad('wrong parameter action in request')
    return true
  }

  m_setMessageReaction(params) {
    const chat = this.chats.get(Number(params.chat_id))
    if (!chat?.messages.has(Number(params.message_id))) throw bad('message to react not found')
    if (Array.isArray(params.reaction) && params.reaction.length > 1) throw bad('REACTIONS_TOO_MANY')
    chat.messages.get(Number(params.message_id))._reaction = params.reaction ?? []
    return true
  }

  m_getFile(params) {
    const rec = this.files.get(String(params.file_id ?? ''))
    if (!rec) throw bad('invalid file_id')
    if (rec.file_size > DOWNLOAD_LIMIT) throw bad('file is too big')
    return { file_id: rec.file_id, file_unique_id: rec.file_unique_id, file_size: rec.file_size, file_path: rec.file_path }
  }

  m_createForumTopic(params) {
    const chat = this._chatForSend({ chat_id: params.chat_id })
    const name = String(params.name ?? '')
    if (name.length < 1 || name.length > 128) throw bad('TOPIC_TITLE_EMPTY')
    const threadId = this.addTopic(chat.id, name)
    return { message_thread_id: threadId, name, icon_color: params.icon_color ?? 0x6fb9f0 }
  }

  m_deleteForumTopic(params) {
    const chat = this.chats.get(Number(params.chat_id))
    if (!chat?.topics.has(Number(params.message_thread_id))) throw bad('message thread not found')
    chat.topics.delete(Number(params.message_thread_id))
    return true
  }

  _settingKey(params) {
    return `${JSON.stringify(params.scope ?? { type: 'default' })}|${params.language_code ?? ''}`
  }

  m_setMyCommands(params) {
    const commands = params.commands
    if (!Array.isArray(commands) || commands.length > 100) throw bad('commands must be an array of at most 100 BotCommand')
    for (const c of commands) {
      if (!/^[a-z0-9_]{1,32}$/.test(String(c?.command ?? ''))) throw bad('BOT_COMMAND_INVALID')
      const d = String(c?.description ?? '')
      if (d.length < 1 || d.length > 256) throw bad('BOT_COMMAND_DESCRIPTION_INVALID')
    }
    this.commands.set(this._settingKey(params), structuredClone(commands))
    return true
  }

  m_getMyCommands(params) {
    return structuredClone(this.commands.get(this._settingKey(params)) ?? [])
  }

  m_deleteMyCommands(params) {
    this.commands.delete(this._settingKey(params))
    return true
  }

  m_setMyDescription(params) {
    const d = String(params.description ?? '')
    if (d.length > 512) throw bad('description is too long')
    this.descriptions.set(params.language_code ?? '', d)
    return true
  }

  m_getMyDescription(params) {
    return { description: this.descriptions.get(params.language_code ?? '') ?? this.descriptions.get('') ?? '' }
  }

  m_setMyShortDescription(params) {
    const d = String(params.short_description ?? '')
    if (d.length > 120) throw bad('short description is too long')
    this.shortDescriptions.set(params.language_code ?? '', d)
    return true
  }

  m_getMyShortDescription(params) {
    return { short_description: this.shortDescriptions.get(params.language_code ?? '') ?? this.shortDescriptions.get('') ?? '' }
  }

  m_setMyName(params) {
    const n = String(params.name ?? '')
    if (n.length > 64) throw bad('name is too long')
    this.names.set(params.language_code ?? '', n)
    if (!params.language_code && n) this.botUser.first_name = n
    return true
  }

  m_getMyName(params) {
    return { name: this.names.get(params.language_code ?? '') ?? this.botUser.first_name }
  }

  // Bot API 10.5: the bot switches topic mode etc. itself; getMe reflects the switches.
  m_setMySettings(params) {
    for (const k of ['has_topics_enabled', 'allows_users_to_create_topics', 'has_topic_sidebar']) if (typeof params[k] === 'boolean') this.botUser[k] = params[k]
    Object.assign(this.mySettings, params)
    return true
  }
}

/**
 * Starts a fake Bot API on 127.0.0.1 (ephemeral port).
 * @param {ConstructorParameters<typeof FakeBotApi>[0]} [opts]
 */
export async function startFakeBotApi(opts) {
  return new FakeBotApi(opts).listen()
}
