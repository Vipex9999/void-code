// Telegram Bot API client: one HTTP call per method, file uploads (multipart) and file downloads.
//
// Every failure becomes a TelegramError whose `kind` tells the caller what to do next:
//   conflict      409: another getUpdates/webhook owns this bot. Stop polling, show the checklist.
//   unauthorized  401/404 on a method: the token is wrong or was revoked. Retrying cannot help.
//   flood         429: Telegram refused, nothing was posted; `retryAfter` (s) says when to try again.
//   bad_request   400 and other 4xx (and local refusals: file too big, file missing). Permanent for this request.
//   forbidden     403: the user blocked the bot (or a similar refusal). Permanent for this chat.
//   network       the request certainly did not change anything: it never left (refused, DNS, TLS), or
//                 the method has no side effect worth worrying about. Safe to repeat.
//   timeout       a method without side effects ran out of time. Safe to repeat.
//   unclear       a method WITH a side effect (send*, copy*, forward*, createForumTopic) may have reached
//                 Telegram: the deadline passed or the connection broke after the request was written, or a
//                 5xx/garbled answer came back. The message may already be in the chat, so the outbox must
//                 NOT resend it (a duplicate approval card is worse than a missing one; the user can ask).
//
// The token is part of every URL (/bot<token>/method), so it would leak through any error text that echoes
// the URL. Nothing here keeps a raw transport error: only its code and a redacted message survive, and
// every message passes redactToken(). Plain http is accepted only for loopback (the fake Bot API in tests,
// VOID_TELEGRAM_BASE_URL), so the token never crosses a network unencrypted.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

/** Bot API upload limits (core.telegram.org/bots/api#sending-files). */
export const UPLOAD_LIMIT_BYTES = 50 * 1024 * 1024
export const PHOTO_LIMIT_BYTES = 10 * 1024 * 1024
/** getFile only serves files up to 20 MB (core.telegram.org/bots/api#getfile). */
export const DOWNLOAD_LIMIT_BYTES = 20 * 1024 * 1024

export const DEFAULT_TIMEOUT_MS = 30_000
// A long poll answers after `timeout` seconds at the latest; the grace covers a slow network round trip so the
// client deadline never fires before Telegram's own.
const LONG_POLL_GRACE_MS = 15_000
// Uploads and downloads scale with size: a floor of ~50 KB/s keeps a 50 MB file on a slow line from being
// cut off, while a dead connection still ends in bounded time.
const TRANSFER_BYTES_PER_MS = 50
const TRANSFER_MAX_MS = 15 * 60_000

/** @typedef {'conflict'|'unauthorized'|'flood'|'bad_request'|'forbidden'|'network'|'timeout'|'unclear'} TelegramErrorKind */

// Methods whose repetition would show the user something twice. Edits, answers, settings and deletes are not
// here: repeating them ends in the same state (or a harmless 400 such as "message is not modified").
const SIDE_EFFECT_METHOD = /^(send(?!ChatAction$|MessageDraft$)|copyMessages?$|forwardMessages?$|createForumTopic$|postStory$)/

/** Whether repeating `method` after an unknown outcome could duplicate something in the chat. */
export const mayHaveSideEffect = method => SIDE_EFFECT_METHOD.test(String(method))

// Transport error codes that happen before a single byte of the request reached the server: the request
// certainly did nothing. Everything else (reset, socket closed, headers/body timeout) may follow a write.
const NEVER_SENT_CODES = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NODATA', 'EAI_NONAME', 'EHOSTUNREACH', 'ENETUNREACH',
  'ENETDOWN', 'EHOSTDOWN', 'EADDRNOTAVAIL', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_CONNECT', 'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_SSL_WRONG_VERSION_NUMBER', 'ERR_TLS_HANDSHAKE_TIMEOUT',
])

// A real token is "<bot id>:<35 chars>". The general pattern also catches a token that is not the client's own
// (an old one in a log line, one pasted into an error) — those are just as secret.
const TOKEN_SHAPE = /\d{5,16}:[A-Za-z0-9_-]{30,64}/g

/**
 * Text with every bot token removed: the given token wherever it appears, `/bot<anything>/` URL parts, and
 * anything shaped like a token.
 * @param {unknown} text
 * @param {string} [token]
 */
export function redactToken(text, token) {
  let out = text == null ? '' : String(text)
  if (token && token.length >= 4) out = out.split(token).join('<token>')
  out = out.replace(/\/bot[^/\s?#"']+/g, '/bot<token>')
  return out.replace(TOKEN_SHAPE, '<token>')
}

/** A token we can safely put in a URL path. Telegram's own format is checked loosely: fakes use shorter ones. */
export const isPlausibleToken = token => typeof token === 'string' && /^[A-Za-z0-9:_-]{4,128}$/.test(token)

export class TelegramError extends Error {
  /**
   * @param {{ kind: TelegramErrorKind, code?: number|null, description?: string, retryAfter?: number|null,
   *   method?: string, local?: boolean, aborted?: boolean, reason?: string|null, causeCode?: string|null,
   *   migrateToChatId?: number|null }} init
   */
  constructor({ kind, code = null, description = '', retryAfter = null, method = '', local = false, aborted = false, reason = null, causeCode = null, migrateToChatId = null }) {
    const desc = redactToken(description)
    super(`Telegram ${method || 'request'} failed (${kind}${code != null ? ` ${code}` : ''}): ${desc}`)
    this.name = 'TelegramError'
    /** HTTP status or Telegram error_code; null when no answer came back. */
    this.code = code
    /** Telegram's description (redacted), or what went wrong locally. */
    this.description = desc
    /** Seconds to wait (429 only), else null. */
    this.retryAfter = retryAfter
    /** @type {TelegramErrorKind} */
    this.kind = kind
    this.method = method
    /** Refused here before anything was sent (bad file, size limit, token format). */
    this.local = local
    /** The caller's own signal ended the request (stop, shutdown), not a deadline. */
    this.aborted = aborted
    /** Machine-readable cause of a local refusal: file_too_big | file_missing | invalid_token | invalid_path. */
    this.reason = reason
    /** Transport error code (ECONNREFUSED, UND_ERR_SOCKET, ...) when no HTTP answer came. */
    this.causeCode = causeCode
    /** Group became a supergroup (400 with parameters.migrate_to_chat_id). */
    this.migrateToChatId = migrateToChatId
  }

  /** Repeating the same request later may succeed (after `retryAfter` for flood). */
  get retryable() {
    return this.kind === 'network' || this.kind === 'timeout' || this.kind === 'flood'
  }
}

// ---- predicates on Telegram's descriptions (its texts are the only signal for these cases) ----
const descIs = re => err => err instanceof TelegramError && re.test(err.description)
/** An edit that changed nothing: the target already shows this content, so treat it as done. */
export const isNotModified = descIs(/message is not modified/i)
/** A topic that the user deleted (or never existed): fall back to the flat chat. */
export const isThreadNotFound = descIs(/message thread not found|TOPIC_DELETED|TOPIC_CLOSED/i)
/** The HTML did not parse: a render bug, resend as plain text only if the caller decides so. */
export const isCantParseEntities = descIs(/can't parse entities|can't find end of/i)
/** The message to edit/delete is gone (deleted by the user, too old). */
export const isMessageGone = descIs(/message to (edit|delete) not found|message can't be (edited|deleted)|MESSAGE_ID_INVALID/i)
/** The message to reply to is gone; resend without reply_parameters or with allow_sending_without_reply. */
export const isReplyTargetGone = descIs(/message to be replied not found|replied message not found/i)
/** answerCallbackQuery came too late (>15 min or answered twice): the tap itself still counts. */
export const isQueryTooOld = descIs(/query is too old|query ID is invalid/i)
/** Too big for the Bot API (local check or Telegram's own "file is too big"). */
export const isFileTooBig = err => err instanceof TelegramError && (err.reason === 'file_too_big' || /file is too big|too large/i.test(err.description))

/**
 * Seconds to wait for a 429: parameters.retry_after, else the "retry after N" in the description, else the
 * Retry-After header. Null when nothing says.
 * @param {any} body @param {string|null} [header]
 */
export function parseRetryAfter(body, header = null) {
  const fromParams = Number(body?.parameters?.retry_after)
  if (Number.isFinite(fromParams) && fromParams >= 0) return fromParams
  const m = /retry after (\d+)/i.exec(String(body?.description ?? ''))
  if (m) return Number(m[1])
  const fromHeader = Number(header)
  if (header != null && header !== '' && Number.isFinite(fromHeader) && fromHeader >= 0) return fromHeader
  return null
}

/** @param {number} status @param {boolean} sideEffect @returns {TelegramErrorKind} */
function kindForStatus(status, sideEffect) {
  if (status === 409) return 'conflict'
  // Telegram answers an unknown or revoked token with 401, and a token that does not name a bot at all with 404.
  if (status === 401 || status === 404) return 'unauthorized'
  if (status === 429) return 'flood'
  if (status === 403) return 'forbidden'
  // 5xx: Telegram (or a proxy in front of it) failed while handling the request — it may have posted already.
  if (status >= 500) return sideEffect ? 'unclear' : 'network'
  return 'bad_request'
}

// Walks err.cause / AggregateError.errors (happy eyeballs wraps each attempt) for transport codes.
function transportCodes(err) {
  const codes = []
  const seen = new Set()
  const visit = (e, depth) => {
    if (!e || typeof e !== 'object' || seen.has(e) || depth > 6) return
    seen.add(e)
    if (typeof e.code === 'string') codes.push(e.code)
    visit(e.cause, depth + 1)
    if (Array.isArray(e.errors)) for (const inner of e.errors) visit(inner, depth + 1)
  }
  visit(err, 0)
  return codes
}

function transportMessage(err) {
  const parts = []
  for (let e = err, i = 0; e && i < 4; e = e.cause, i++) if (e.message) parts.push(String(e.message))
  return parts.join(': ') || 'connection failed'
}

/** @param {string} baseUrl */
function normalizeBaseUrl(baseUrl) {
  let url
  try {
    url = new URL(String(baseUrl))
  } catch {
    throw new TypeError('Telegram base URL is not a valid URL')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new TypeError('Telegram base URL must be http(s)')
  // The token travels in the path; over plain http only to this computer (a fake API in tests).
  const loopback = /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])$/i.test(url.hostname)
  if (url.protocol === 'http:' && !loopback) throw new TypeError('Telegram base URL may use http only for 127.0.0.1/localhost')
  if (url.search || url.hash || url.username || url.password) throw new TypeError('Telegram base URL must not carry a query, fragment or credentials')
  return url.origin + url.pathname.replace(/\/+$/, '')
}

// Multipart fields are text: objects (reply_markup, reply_parameters, entities, media) go as JSON, like Telegram expects.
const fieldValue = v => (typeof v === 'object' ? JSON.stringify(v) : String(v))

/**
 * Relative Telegram file path ("documents/file_12.pdf"), checked so it cannot leave /file/bot<token>/.
 * @param {unknown} filePath
 */
function safeFilePath(filePath) {
  if (typeof filePath !== 'string' || !filePath || filePath.length > 1024) return null
  // eslint-disable-next-line no-control-regex
  if (/[\\?#\u0000-\u001f\u007f]/.test(filePath) || filePath.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(filePath)) return null
  const segments = filePath.split('/')
  if (segments.some(s => s === '' || s === '.' || s === '..')) return null
  return segments.map(encodeURIComponent).join('/')
}

/**
 * @typedef {{ path: string, filename?: string, contentType?: string }
 *   | { data: Uint8Array|ArrayBuffer|Blob|string, filename?: string, contentType?: string }} UploadFile
 * A file for a multipart field: read from disk (streamed, not loaded) or given in memory.
 */

/**
 * @param {{ token: string, baseUrl?: string, fetch?: typeof globalThis.fetch,
 *   log?: ((line: string) => void) | { debug?: Function, info?: Function, warn?: Function, error?: Function },
 *   clock?: { setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout } }} deps
 */
export function createBotApi({ token, baseUrl = process.env.VOID_TELEGRAM_BASE_URL || 'https://api.telegram.org', fetch = globalThis.fetch, log, clock = globalThis }) {
  const base = normalizeBaseUrl(baseUrl)
  const tokenOk = isPlausibleToken(token)
  // The numeric part before ':' is the bot's user id: public, handy for logs and for "is this the same bot?".
  const botId = tokenOk && /^\d+:/.test(token) ? Number(token.split(':')[0]) : null

  const emit = (level, text) => {
    const line = redactToken(text, token)
    try {
      if (typeof log === 'function') log(`[telegram] ${level}: ${line}`)
      else log?.[level]?.(line)
    } catch {
      // a broken logger must never turn a Telegram answer into a failure
    }
  }

  const fail = init => {
    const err = new TelegramError({ ...init, description: redactToken(init.description, token) })
    // Local refusals are the caller's input; transport failures and refusals are worth one line.
    emit(init.local ? 'debug' : 'warn', err.message)
    return err
  }

  // One deadline + the caller's signal. `state.timedOut` tells a deadline from the caller stopping us.
  function deadline(timeoutMs, signal) {
    const ctl = new AbortController()
    const state = { timedOut: false }
    const timer = clock.setTimeout(() => {
      state.timedOut = true
      ctl.abort(new Error('deadline'))
    }, Math.max(1, timeoutMs))
    const onAbort = () => ctl.abort(signal.reason)
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    return {
      signal: ctl.signal,
      state,
      done() {
        clock.clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      },
    }
  }

  // A fetch/body error turned into a TelegramError: deadline, caller abort, or transport failure.
  function transportFailure(err, { method, sideEffect, state, signal }) {
    if (err instanceof TelegramError) return err
    const aborted = !state.timedOut && Boolean(signal?.aborted)
    if (state.timedOut || aborted) {
      return fail({ kind: sideEffect ? 'unclear' : 'timeout', method, aborted, description: aborted ? 'request cancelled' : 'no answer before the deadline' })
    }
    const codes = transportCodes(err)
    const neverSent = codes.length > 0 && codes.some(c => NEVER_SENT_CODES.has(c))
    const kind = !sideEffect || neverSent ? 'network' : 'unclear'
    return fail({ kind, method, causeCode: codes[0] ?? null, description: transportMessage(err) })
  }

  /** @param {Record<string, UploadFile>} files @param {string} method */
  async function buildForm(method, params, files) {
    const form = new FormData()
    for (const [k, v] of Object.entries(params ?? {})) {
      if (v === undefined || v === null || Object.hasOwn(files, k)) continue
      form.append(k, fieldValue(v))
    }
    let total = 0
    for (const [field, file] of Object.entries(files)) {
      if (!file || typeof file !== 'object') throw fail({ kind: 'bad_request', method, local: true, reason: 'file_missing', description: `no file for field ${field}` })
      let blob
      let filename = file.filename
      if ('path' in file && file.path) {
        try {
          // openAsBlob streams from disk at send time instead of loading 50 MB into memory.
          blob = await fs.openAsBlob(file.path, { type: file.contentType ?? '' })
        } catch (e) {
          throw fail({ kind: 'bad_request', method, local: true, reason: 'file_missing', description: `cannot read the file to upload (${e?.code ?? 'error'})` })
        }
        filename ??= path.basename(file.path)
      } else if ('data' in file && file.data != null) {
        const d = file.data
        blob = d instanceof Blob ? d : new Blob([typeof d === 'string' ? d : d instanceof ArrayBuffer ? new Uint8Array(d) : d], { type: file.contentType ?? '' })
      } else {
        throw fail({ kind: 'bad_request', method, local: true, reason: 'file_missing', description: `no file for field ${field}` })
      }
      const limit = method === 'sendPhoto' ? PHOTO_LIMIT_BYTES : UPLOAD_LIMIT_BYTES
      total += blob.size
      if (blob.size > limit || total > UPLOAD_LIMIT_BYTES) {
        throw fail({ kind: 'bad_request', code: 413, method, local: true, reason: 'file_too_big', description: `file is too big for ${method} (${blob.size} bytes, limit ${limit})` })
      }
      // Telegram names the file in the chat after this; a path-like or empty name would look broken.
      form.append(field, blob, (filename && path.basename(String(filename))) || field)
    }
    return { form, total }
  }

  /**
   * Calls a Bot API method. Resolves with `result`, throws TelegramError.
   * @param {string} method
   * @param {Record<string, unknown>} [params]
   * @param {{ timeoutMs?: number, signal?: AbortSignal, files?: Record<string, UploadFile>, sideEffect?: boolean }} [opts]
   */
  async function call(method, params = {}, { timeoutMs, signal, files, sideEffect = mayHaveSideEffect(method) } = {}) {
    if (typeof method !== 'string' || !/^[A-Za-z]{1,64}$/.test(method)) {
      throw fail({ kind: 'bad_request', method: String(method).slice(0, 64), local: true, description: 'invalid method name' })
    }
    if (!tokenOk) throw fail({ kind: 'unauthorized', code: 401, method, local: true, reason: 'invalid_token', description: 'the bot token has an invalid format' })
    if (signal?.aborted) throw fail({ kind: 'timeout', method, local: true, aborted: true, description: 'request cancelled before it started' })

    let body
    const headers = {}
    let transferBytes = 0
    if (files && Object.keys(files).length) {
      const built = await buildForm(method, params, files)
      body = built.form // fetch sets the multipart boundary header itself
      transferBytes = built.total
    } else {
      const clean = {}
      for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined) clean[k] = v
      body = JSON.stringify(clean)
      headers['content-type'] = 'application/json'
    }

    const longPoll = method === 'getUpdates' ? Math.max(0, Number(params?.timeout) || 0) * 1000 + LONG_POLL_GRACE_MS : 0
    const ms = timeoutMs ?? Math.min(TRANSFER_MAX_MS, Math.max(DEFAULT_TIMEOUT_MS, longPoll) + transferBytes / TRANSFER_BYTES_PER_MS)
    const d = deadline(ms, signal)
    try {
      let res
      try {
        res = await fetch(`${base}/bot${token}/${method}`, { method: 'POST', headers, body, signal: d.signal })
      } catch (err) {
        throw transportFailure(err, { method, sideEffect, state: d.state, signal })
      }
      let text
      try {
        text = await res.text()
      } catch (err) {
        throw transportFailure(err, { method, sideEffect, state: d.state, signal })
      }
      let json = null
      try {
        json = JSON.parse(text)
      } catch {
        // A proxy's HTML page or a cut-off body. The status still classifies it.
      }
      if (json && json.ok === true && res.ok) return json.result
      const status = Number(json?.error_code) || res.status
      if (!json || typeof json !== 'object') {
        // 2xx without readable JSON: the request was handled and we cannot tell how.
        const kind = res.ok ? (sideEffect ? 'unclear' : 'network') : kindForStatus(status, sideEffect)
        throw fail({ kind, code: res.status, method, description: `unreadable answer (HTTP ${res.status})` })
      }
      throw fail({
        kind: kindForStatus(status, sideEffect),
        code: status,
        method,
        description: String(json.description ?? `HTTP ${res.status}`),
        retryAfter: status === 429 ? parseRetryAfter(json, res.headers.get('retry-after')) : null,
        migrateToChatId: json.parameters?.migrate_to_chat_id ?? null,
      })
    } finally {
      d.done()
    }
  }

  /**
   * Downloads a file Telegram named in getFile (`file_path`). Streams, hashes and enforces `maxBytes`
   * while reading, so a lying Content-Length cannot fill the disk. With `toFile` the bytes go to
   * `<toFile>.part-*` first and are renamed only when complete, so a cut-off download never looks finished.
   * @param {string} filePath
   * @param {{ maxBytes?: number, timeoutMs?: number, signal?: AbortSignal, toFile?: string, expectedBytes?: number }} [opts]
   * @returns {Promise<{ bytes: number, sha256: string, data?: Buffer, path?: string }>}
   */
  async function download(filePath, { maxBytes = DOWNLOAD_LIMIT_BYTES, timeoutMs, signal, toFile, expectedBytes } = {}) {
    const method = 'download'
    if (!tokenOk) throw fail({ kind: 'unauthorized', code: 401, method, local: true, reason: 'invalid_token', description: 'the bot token has an invalid format' })
    const rel = safeFilePath(filePath)
    if (!rel) throw fail({ kind: 'bad_request', method, local: true, reason: 'invalid_path', description: 'invalid file path from Telegram' })
    if (signal?.aborted) throw fail({ kind: 'timeout', method, local: true, aborted: true, description: 'request cancelled before it started' })

    const ms = timeoutMs ?? Math.min(TRANSFER_MAX_MS, DEFAULT_TIMEOUT_MS + (expectedBytes ?? maxBytes) / TRANSFER_BYTES_PER_MS)
    const d = deadline(ms, signal)
    const ctx = { method, sideEffect: false, state: d.state, signal }
    let part = null
    let handle = null
    try {
      let res
      try {
        res = await fetch(`${base}/file/bot${token}/${rel}`, { method: 'GET', signal: d.signal })
      } catch (err) {
        throw transportFailure(err, ctx)
      }
      if (!res.ok) {
        let json = null
        try {
          json = JSON.parse(await res.text())
        } catch {
          // body irrelevant beyond the description
        }
        // On the file route 404 means "no such file (expired link, wrong path)", not a bad token: getFile
        // with the same token just worked.
        const kind = res.status === 404 ? 'bad_request' : kindForStatus(res.status, false)
        throw fail({ kind, code: res.status, method, description: String(json?.description ?? `HTTP ${res.status}`), retryAfter: res.status === 429 ? parseRetryAfter(json, res.headers.get('retry-after')) : null })
      }
      const declared = Number(res.headers.get('content-length'))
      if (Number.isFinite(declared) && declared > maxBytes) {
        await res.body?.cancel().catch(() => {})
        throw fail({ kind: 'bad_request', code: 413, method, local: true, reason: 'file_too_big', description: `file is too big (${declared} bytes, limit ${maxBytes})` })
      }
      const hash = crypto.createHash('sha256')
      const chunks = []
      let bytes = 0
      if (toFile) {
        await fs.promises.mkdir(path.dirname(toFile), { recursive: true })
        part = `${toFile}.part-${crypto.randomBytes(4).toString('hex')}`
        handle = await fs.promises.open(part, 'wx')
      }
      try {
        for await (const chunk of res.body ?? []) {
          bytes += chunk.byteLength
          if (bytes > maxBytes) {
            d.done()
            throw fail({ kind: 'bad_request', code: 413, method, local: true, reason: 'file_too_big', description: `file is too big (more than ${maxBytes} bytes)` })
          }
          hash.update(chunk)
          if (handle) await handle.write(chunk)
          else chunks.push(Buffer.from(chunk))
        }
      } catch (err) {
        throw transportFailure(err, ctx)
      }
      const sha256 = hash.digest('hex')
      if (handle) {
        await handle.close()
        handle = null
        await fs.promises.rename(part, toFile)
        part = null
        return { bytes, sha256, path: toFile }
      }
      return { bytes, sha256, data: Buffer.concat(chunks, bytes) }
    } finally {
      d.done()
      if (handle) await handle.close().catch(() => {})
      if (part) await fs.promises.rm(part, { force: true }).catch(() => {})
    }
  }

  /**
   * getFile + download in one: refuses files over `maxBytes` from the size Telegram reports, before any byte moves.
   * @param {string} fileId
   * @param {Parameters<typeof download>[1]} [opts]
   * @returns {Promise<{ file: { file_id: string, file_unique_id?: string, file_size?: number, file_path?: string }, bytes: number, sha256: string, data?: Buffer, path?: string }>}
   */
  async function getFileAndDownload(fileId, opts = {}) {
    const maxBytes = opts.maxBytes ?? DOWNLOAD_LIMIT_BYTES
    const file = await call('getFile', { file_id: fileId }, { timeoutMs: opts.timeoutMs, signal: opts.signal })
    if (Number(file?.file_size) > maxBytes) {
      throw fail({ kind: 'bad_request', code: 413, method: 'getFile', local: true, reason: 'file_too_big', description: `file is too big (${file.file_size} bytes, limit ${maxBytes})` })
    }
    if (!file?.file_path) throw fail({ kind: 'bad_request', method: 'getFile', description: 'Telegram returned no file_path' })
    const result = await download(file.file_path, { ...opts, maxBytes, expectedBytes: Number(file.file_size) || undefined })
    return { file, ...result }
  }

  return {
    call,
    download,
    getFileAndDownload,
    /** The bot's numeric user id from the token (public), or null. */
    botId,
    /** Where requests go (no token), for diagnostics. */
    baseUrl: base,
    /** Masked token for display: first digits of the bot id only. */
    get maskedToken() {
      return botId ? `${botId}:••••` : '••••'
    },
  }
}
