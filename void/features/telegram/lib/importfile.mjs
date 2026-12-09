// "Aus Datei übernehmen…": take a bot token (and, if present, the chat it talked to) from another program's file.
//
// Accepted: JSON (e.g. another bot program's telegram.local.json with `bot_token` and `chat_id`), .env files and plain
// text (a pasted BotFather message). Only two things are read: a bot token matching TOKEN_RE and one positive
// chat id. Everything else in the file is ignored, and nothing from it is ever logged or put into an error: a
// file like this usually holds other secrets too. The file is only read, never changed, moved or deleted.
//
// The same finder serves the wizard's token field, which accepts the whole BotFather answer.
import fs from 'node:fs/promises'
import util from 'node:util'

/** The whole value must be a token. Bot ids are digits; the secret part is base64url-ish and at least 30 chars. */
export const TOKEN_RE = /^\d+:[A-Za-z0-9_-]{30,}$/
// Inside free text the token must stand alone: not glued to letters or more token characters on either side.
// A colon in front is fine: "HTTP API:123…" when a copy lost the line break after BotFather's "API:".
const TOKEN_IN_TEXT_RE = /(?<![A-Za-z0-9_-])(\d{1,20}:[A-Za-z0-9_-]{30,})(?![A-Za-z0-9_-])/g
/** An import is a small settings file; anything bigger is not what the user meant to pick. */
export const MAX_FILE_BYTES = 1024 * 1024
const MAX_DEPTH = 8

/**
 * @typedef {'json'|'env'|'text'} SourceFormat
 * @typedef {{ ok: true, token: string, chatId: number|null, format: SourceFormat, notes: string[] }} ImportFound
 *   notes: 'chat_id_ambiguous' | 'chat_id_not_private' | 'chat_id_invalid' — reasons the chat id was left out
 * @typedef {{ ok: false, reason: 'no_token'|'ambiguous_token'|'too_large'|'unreadable'|'binary'|'empty' }} ImportFailed
 * @typedef {ImportFound|ImportFailed} ImportResult
 */

/** Key names compared without case, `_`, `-`, `.` and spaces: `BOT_TOKEN`, `botToken`, `bot-token` are the same. */
const keyOf = key => String(key).toLowerCase().replace(/[\s_.-]/g, '')
const TOKEN_KEYS = new Set(['bottoken', 'token', 'telegramtoken', 'telegrambottoken', 'tgtoken', 'tgbottoken', 'apitoken', 'telegramapitoken'])
// chat_id, TELEGRAM_CHAT_ID, ownerChatId, allowed_chat_ids …
const isChatKey = key => /chatids?$/.test(keyOf(key))

/**
 * Turns bytes into text: UTF-8 with or without BOM, and UTF-16 with BOM (Notepad's "Unicode"). NUL bytes without a
 * UTF-16 BOM mean a binary file, which is refused rather than guessed at.
 * @param {Buffer|string} input
 * @returns {string|null}
 */
export function decodeText(input) {
  if (typeof input === 'string') return input.replace(/^﻿/, '')
  if (!Buffer.isBuffer(input)) return null
  if (input[0] === 0xff && input[1] === 0xfe) return input.subarray(2).toString('utf16le')
  if (input[0] === 0xfe && input[1] === 0xff) {
    // swap16 needs an even length; a dangling last byte cannot be a character anyway.
    const body = Buffer.from(input.subarray(2, 2 + ((input.length - 2) & ~1)))
    return body.swap16().toString('utf16le')
  }
  if (input.includes(0)) return null
  return input.toString('utf8').replace(/^﻿/, '')
}

/**
 * A positive chat id from a number or a numeric string, else why not. Negative ids are groups and channels,
 * which can never be the owner's private chat.
 * @returns {{ id: number } | { note: 'chat_id_not_private'|'chat_id_invalid' }}
 */
function chatIdFrom(value) {
  let n = null
  if (typeof value === 'number') n = value
  else if (typeof value === 'string' && /^\s*-?\d{1,16}\s*$/.test(value)) n = Number(value.trim())
  if (n === null || !Number.isSafeInteger(n) || n === 0) return { note: 'chat_id_invalid' }
  if (n < 0) return { note: 'chat_id_not_private' }
  return { id: n }
}

/**
 * Picks the one token from what was found. Several different tokens: the ones under a token-like key win; if that
 * still leaves more than one, the file is ambiguous and the user pastes the token by hand.
 * @param {{ value: string, keyed: boolean }[]} found
 */
function pickToken(found) {
  const distinct = [...new Set(found.map(f => f.value))]
  if (distinct.length <= 1) return distinct.length ? { token: distinct[0] } : { reason: 'no_token' }
  const keyed = [...new Set(found.filter(f => f.keyed).map(f => f.value))]
  return keyed.length === 1 ? { token: keyed[0] } : { reason: 'ambiguous_token' }
}

/** @param {{ id?: number, note?: string }[]} found */
function pickChatId(found, notes) {
  const ids = [...new Set(found.filter(f => f.id !== undefined).map(f => f.id))]
  if (ids.length === 1) return ids[0]
  if (ids.length > 1) notes.push('chat_id_ambiguous')
  else for (const f of found) if (f.note && !notes.includes(f.note)) notes.push(f.note)
  return null
}

function fromJson(value) {
  const tokens = []
  const chats = []
  const walk = (node, key, depth) => {
    if (depth > MAX_DEPTH || node === null || node === undefined) return
    if (typeof node === 'string') {
      const v = node.trim()
      if (TOKEN_RE.test(v)) tokens.push({ value: v, keyed: key !== null && TOKEN_KEYS.has(keyOf(key)) })
      else if (key !== null && isChatKey(key)) chats.push(chatIdFrom(v))
      return
    }
    if (typeof node === 'number') {
      if (key !== null && isChatKey(key)) chats.push(chatIdFrom(node))
      return
    }
    if (Array.isArray(node)) {
      // A list under a chat key (e.g. allowed_chat_ids: [123]) counts like its items; a list is never a token key.
      for (const item of node) walk(item, key !== null && isChatKey(key) ? key : null, depth + 1)
      return
    }
    if (typeof node === 'object') for (const [k, v] of Object.entries(node)) walk(v, k, depth + 1)
  }
  walk(value, null, 0)
  return { tokens, chats }
}

/** KEY=VALUE lines, with `export`, quotes and `#` comments; `KEY: VALUE` too (some tools write YAML-ish files). */
function fromEnv(text) {
  const tokens = []
  const chats = []
  let lines = 0
  for (const raw of text.split(/\r?\n|\r/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*[=:]\s*(.*)$/.exec(line)
    if (!m) continue
    lines++
    let value = m[2].trim()
    const q = /^(["'`])(.*)\1/.exec(value)
    value = q ? q[2].trim() : value.replace(/\s+#.*$/, '').trim()
    if (TOKEN_RE.test(value)) tokens.push({ value, keyed: TOKEN_KEYS.has(keyOf(m[1])) || keyOf(m[1]).endsWith('token') })
    else if (isChatKey(m[1])) chats.push(chatIdFrom(value))
  }
  return { tokens, chats, lines }
}

/** Free text: every standalone token, and a chat id only when it is labelled ("chat_id: 123", "Chat-ID 123"). */
function fromText(text) {
  const tokens = [...text.matchAll(TOKEN_IN_TEXT_RE)].map(m => ({ value: m[1], keyed: false }))
  const chats = [...text.matchAll(/chat[\s_-]?id["']?\s*[:=]?\s*["']?(-?\d{1,16})\b/gi)].map(m => chatIdFrom(m[1]))
  return { tokens, chats }
}

/**
 * Keeps the token out of logs and JSON by accident: console.log / util.inspect and JSON.stringify show `••••`.
 * Reading `.token` (or spreading the object) still gives the real value to the code that needs it.
 */
function guard(result) {
  Object.defineProperty(result, util.inspect.custom, { value: () => ({ ...result, token: '••••' }), enumerable: false })
  Object.defineProperty(result, 'toJSON', { value: () => ({ ...result, token: '••••' }), enumerable: false })
  return result
}

/**
 * Finds the token and the chat id in a file's content. Format is detected, not taken from the file name: a
 * `.json` file that is not valid JSON is still searched as .env and as text.
 * @param {Buffer|string} content
 * @returns {ImportResult}
 */
export function extractCredentials(content) {
  const size = typeof content === 'string' ? Buffer.byteLength(content) : content?.length ?? 0
  if (size > MAX_FILE_BYTES) return { ok: false, reason: 'too_large' }
  const text = decodeText(content)
  if (text === null) return { ok: false, reason: 'binary' }
  if (!text.trim()) return { ok: false, reason: 'empty' }

  /** @type {{ format: SourceFormat, tokens: any[], chats: any[] }[]} */
  const attempts = []
  const trimmed = text.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    // JSON.parse errors quote the input (the token included), so the error is swallowed, never passed on.
    try {
      attempts.push({ format: 'json', ...fromJson(JSON.parse(trimmed)) })
    } catch {}
  }
  const env = fromEnv(text)
  if (env.lines > 0) attempts.push({ format: 'env', tokens: env.tokens, chats: env.chats })
  attempts.push({ format: 'text', ...fromText(text) })

  let ambiguous = false
  for (const attempt of attempts) {
    const picked = pickToken(attempt.tokens)
    if (picked.reason === 'no_token') continue
    if (picked.reason === 'ambiguous_token') {
      ambiguous = true
      continue
    }
    const notes = []
    const chatId = pickChatId(attempt.chats, notes)
    return guard({ ok: true, token: picked.token, chatId, format: attempt.format, notes })
  }
  return { ok: false, reason: ambiguous ? 'ambiguous_token' : 'no_token' }
}

/**
 * Just the token, for the wizard's paste field (it accepts the whole BotFather message). Null when there is none
 * or more than one.
 * @param {string} text
 */
export function findToken(text) {
  if (typeof text !== 'string' || text.length > MAX_FILE_BYTES) return null
  const t = text.trim()
  if (TOKEN_RE.test(t)) return t
  const picked = pickToken(fromText(text).tokens)
  return picked.token ?? null
}

/**
 * Reads a file the user picked. Size is checked before reading so a wrong pick (a video, a disk image) costs
 * nothing. Errors say what went wrong, never what the file contains.
 * @param {string} file
 * @param {{ fs?: Pick<typeof fs, 'stat'|'readFile'> }} [deps]
 * @returns {Promise<ImportResult>}
 */
export async function readCredentialsFile(file, { fs: fsp = fs } = {}) {
  try {
    const stat = await fsp.stat(file)
    if (!stat.isFile()) return { ok: false, reason: 'unreadable' }
    if (stat.size > MAX_FILE_BYTES) return { ok: false, reason: 'too_large' }
    return extractCredentials(await fsp.readFile(file))
  } catch {
    return { ok: false, reason: 'unreadable' }
  }
}
