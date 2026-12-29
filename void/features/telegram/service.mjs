// Telegram, the part inside Void Code's server: one local service (127.0.0.1:servicePort('telegram'), base + 3)
// that puts the lib/ modules together and answers the settings panel and presence.cjs.
//
//   Telegram ──getUpdates──► poller ─► intake (owner check, pairing, strangers) ─► router ─► responder ─► T3 (WS RPC)
//   T3 shell stream ─► watcher ─► notifier (presence, quiet hours, involvement) ─┐
//   responder / commands / service lines ────────────────────────────────────────┴► outbox ─► Telegram
//
// Who polls. Telegram allows one getUpdates per bot. On this PC the exclusive bind of the service port decides:
// the instance that wins the port runs the poller, the outbox and the T3 connection; one that finds the port taken
// is on standby, does nothing (it cannot even be reached) and tries the port again every 30 s, so polling moves
// over when the other Void Code closes. A test copy of the app (VOID_PORT_BASE set) never polls unless
// VOID_TELEGRAM_BASE_URL points at a fake Bot API on this machine: it must never take the user's bot away.
//
// When it polls. With a stored token, while the extension is on, and also while the setup runs with the switch
// still off: the host only lets the switch go on once the token and the pairing are in place, and pairing needs
// the poller (the user's "Starten" arrives through it). Answers to threads and cards from the notifier only flow
// while the extension is on.
//
// HTTP. Two kinds of callers:
//   the settings panel in Void Code's window  /v1/telegram/*  no Origin (T3 >= 0.1.12 drops its own on loopback)
//                                                             or Void Code's own origin; other web pages get 403.
//                                                             GET never changes anything. POST bodies are JSON
//                                                             (sent as text/plain so the page needs no preflight).
//   presence.cjs (Electron main process)      /v1/telegram/presence  x-void-token from <data>/token, no Origin.
// Every request needs a loopback Host header (DNS rebinding). Nothing that leaves this service ever contains the
// bot token: the panel sees "123456:••••" at most, logs go through the redactor.
//
// Server shutdown on Windows is a hard kill, so the "offline" line on quit comes from presence.cjs, which posts
// {event:'quit'} while the server still runs; this service then has about 2 s to get the line out.
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { servicePort } from '../../extensions/ports.mjs'
import { createBotApi, TelegramError, redactToken, isFileTooBig, DOWNLOAD_LIMIT_BYTES } from './lib/botapi.mjs'
import { openStore, PRIORITY } from './lib/store.mjs'
import { createPoller } from './lib/poller.mjs'
import { createOutbox } from './lib/outbox.mjs'
import { createPairing, deepLinks } from './lib/pairing.mjs'
import { findToken, readCredentialsFile } from './lib/importfile.mjs'
import { ownApp, ownLinux } from '../../extensions/platform.mjs'
import { createSecrets } from './lib/secrets.mjs'
import { createT3Client } from './lib/t3client.mjs'
import { createWatcher, createKvMemory, lastAssistantText } from './lib/watcher.mjs'
import { createRequests } from './lib/requests.mjs'
import { createNotifier, resolveSettings, minutesOf, storeCardInputs, quietEnd, doneToday } from './lib/notifier.mjs'
import { redactSecrets } from './lib/redact.mjs'
import { route, conversationPartner, PARTNER_TTL_MS } from './lib/router.mjs'
import { cardArrived } from './lib/asked.mjs'
import { createResponder, outboxSink, applySentLink, toRouterRequest, toRouterPending, threadRef } from './lib/responder.mjs'
import { createPinBar } from './lib/pinbar.mjs'
import { createImageRenderer } from './lib/imagecards.mjs'
import { createTopics } from './lib/topics.mjs'
import { createVoice } from './lib/voice.mjs'
import { createSystemVoice, systemVoiceSupported } from './lib/systemvoice.mjs'
import { createCommands, pairingReply, KV } from './lib/commands.mjs'
import {
  decodeCallback, CB, offlineLine, onlineAgain, welcomeCard, takeoverAsk, strangerNotice, overviewCard, notice, escapeHtml,
  fullAnswer, voiceEcho,
} from './lib/render.mjs'
import { t, resolveLang, commandMenu } from './lib/texts.mjs'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export const DEFAULT_SERVICE_TIMING = Object.freeze({
  /** A standby instance tries to take the port over this often (the other Void Code may have closed). */
  standbyRetryMs: 30 * SECOND,
  /** After the last setup step from the panel, the poller keeps running this long with the switch off. */
  setupGraceMs: 15 * MINUTE,
  /** presence.cjs gives a quit 2 s; the line must be out before the server is killed. */
  offlineBudgetMs: 1_800,
  /** Switching the extension off waits this long for the "ausgeschaltet" line. */
  disableBudgetMs: 3_000,
  /** "Wieder da – n Nachrichten nachgeholt" waits this long after the first round, so the backlog is counted. */
  backAgainDelayMs: 3 * SECOND,
  /** A stored token that could not be read (a busy logon, a locked keyring) is tried again after this long. */
  secretRetryMs: 30 * SECOND,
  /** A token is checked with getMe again after this long (checks of the extension page). */
  verifyFreshMs: 10 * MINUTE,
  /** The pairing link is shown only after the poller adopted the bot (K16), at most this long. */
  adoptWaitMs: 5 * SECOND,
  /** store.cleanup and the inbox sweep. */
  cleanupEveryMs: 6 * HOUR,
  /** Saved media are deleted after this long (the agents had them as a path). */
  inboxRetentionMs: 7 * DAY,
  /** Plan 8.8: at most this many messages per minute and media per 10 min are taken in from the owner. */
  maxMessagesPerMinute: 30,
  maxMediaPer10Min: 20,
})

const LOG_LINES = 300
/** How many of the most recently active threads get a handle for the picker without having sent a card. */
const RECENT_LINKS = 12
const MAX_BODY = 64 * 1024
const KV_OFFLINE = 'telegram:offline'
const KV_BLOCKED = 'telegram:blocked'
const KV_LEFT = 'telegram:leftChats'
const KV_PAIR_SESSION = 'telegram:pairingSession'
const KV_PAIR_ATTEMPTS = 'telegram:pairAttempts'
const KV_BOT_SETUP = 'telegram:botSetup'
/** Panel routes that talk to the Bot API; a test copy refuses them (pollingAllowed). */
const BOT_ROUTES = new Set(['token', 'import-file', 'pairing/start', 'setup-bot', 'webhook/delete', 'test-message', 'retry', 'topics/cleanup'])
/** Why a voice note was not transcribed → what the user is told (texts m.voice*). */
const VOICE_FAILURE_KEYS = { no_model: 'm.voiceNoModel', unsupported: 'm.voiceUnsupported', empty: 'm.voiceEmpty' }
const SETTINGS_KEYS = ['mode', 'detail', 'doneMode', 'quiet', 'keepAwake', 'lang', 'uiLang', 'alwaysAsk', 'timeZone', 'imageCards', 'liveCards', 'view', 'voiceIn', 'voiceEcho', 'voiceReplies', 'voiceEngine', 'voiceName', 'voiceModel', 'voiceSpeed']

// Same Host rule as the extension host and Computer Use (void/extensions/host.mjs).
const loopbackHost = host => !host || /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host)

/** The origin of T3's Vite dev server, when this server runs as a dev build (T3 reads the same variable). */
function devServerOrigin(env) {
  const raw = env?.VITE_DEV_SERVER_URL
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'http:' || !/^(127\.\d+\.\d+\.\d+|localhost|\[::1\])$/i.test(u.hostname)) return null
    return u.origin
  } catch {
    return null
  }
}

/**
 * Whether an Origin is Void Code's own window. Stricter than Computer Use on purpose: this panel API needs no token
 * and can change who owns the bot, so "any page on http://localhost:<port>" (an agent's preview, a dev server a
 * prompt-injected page runs on) must not count. The packaged window sends no Origin on loopback (T3 >= 0.1.12) or
 * t3code://; only a dev build (VITE_DEV_SERVER_URL set) also accepts exactly its own dev server's origin.
 */
export function windowOrigin(origin, env = process.env) {
  if (typeof origin !== 'string' || !origin) return false
  if (/^t3code(-dev)?:\/\/[a-z0-9.-]*$/i.test(origin)) return true
  const dev = devServerOrigin(env)
  return dev !== null && origin === dev
}

/** Small texts of the service itself (de + en), next to texts.mjs which holds the bot's cards. */
export const SERVICE_TEXTS = Object.freeze({
  de: Object.freeze({ test: 'Test: Die Verbindung steht.' }),
  en: Object.freeze({ test: 'Test: The connection works.' }),
})

const realClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: id => clearTimeout(id),
}

const sleep = (ms, clock = realClock) => new Promise(resolve => {
  const timer = clock.setTimeout(resolve, ms)
  timer?.unref?.()
})

/** Whether a test copy of the app may poll: only against a Bot API on this machine (a fake), never the real one. */
export function pollingAllowed(env = process.env) {
  if (env.VOID_PORT_BASE === undefined || env.VOID_PORT_BASE === '') return true
  const url = env.VOID_TELEGRAM_BASE_URL
  if (!url) return false
  try {
    const host = new URL(url).hostname
    return host === 'localhost' || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host)
  } catch {
    return false
  }
}

/**
 * The PC named in a bot's short description that Void Code itself wrote ("Void Code · aktiv auf <PC>" in either
 * language), else null. A description someone typed by hand never matches, so only Void Code's own mark counts.
 * @param {unknown} text
 * @returns {string|null}
 */
export function activeOnPc(text) {
  if (typeof text !== 'string') return null
  for (const lang of ['de', 'en']) {
    const [head, tail] = t(lang, 'bot.shortActive', { pc: '\u0000' }).split('\u0000')
    if (text.length > head.length + tail.length && text.startsWith(head) && text.endsWith(tail)) {
      const pc = text.slice(head.length, text.length - tail.length).trim()
      if (pc) return pc
    }
  }
  return null
}

/** "Void Code · <PC>" within Telegram's 64 characters for a bot name (decision F5). */
export function botDisplayName(pcName) {
  const pc = String(pcName ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 50) || 'PC'
  return `Void Code · ${pc}`
}

/** A file name for a saved medium: no path separators, no device names, short, with a fitting extension. */
export function mediaFileName(media, messageId, at = Date.now()) {
  const fallbackExt = { photo: 'jpg', voice: 'oga', audio: 'mp3', video: 'mp4', video_note: 'mp4', animation: 'mp4', sticker: 'webp' }[media?.type] ?? 'bin'
  let base = String(media?.file_name ?? '').normalize('NFKC').replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '-').replace(/\s+/g, ' ').trim()
  base = base.replace(/^[.\s-]+|[.\s]+$/g, '')
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(base)) base = `_${base}`
  if (!base) base = `${media?.type ?? 'file'}.${fallbackExt}`
  if (!/\.[A-Za-z0-9]{1,8}$/.test(base)) base += `.${fallbackExt}`
  if (base.length > 80) {
    const ext = base.slice(base.lastIndexOf('.'))
    base = base.slice(0, 80 - ext.length) + ext
  }
  const stamp = new Date(at).toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')
  return `${stamp}-${Number(messageId) || 0}-${base}`
}

/** Settings from the panel, checked; unknown keys and wrong values are refused, not silently dropped. */
export function validateSettings(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return { error: 'body' }
  const out = {}
  for (const [key, value] of Object.entries(patch)) {
    if (!SETTINGS_KEYS.includes(key)) return { error: 'unknown_setting', key }
    switch (key) {
      case 'mode':
        if (!['away', 'always', 'followed'].includes(value)) return { error: 'bad_value', key }
        break
      case 'detail':
        if (!['full', 'summary', 'hint'].includes(value)) return { error: 'bad_value', key }
        break
      case 'doneMode':
        if (!['involved', 'all', 'none'].includes(value)) return { error: 'bad_value', key }
        break
      case 'keepAwake':
      case 'alwaysAsk':
      case 'imageCards':
      case 'liveCards':
      case 'voiceIn':
      case 'voiceEcho':
        if (typeof value !== 'boolean') return { error: 'bad_value', key }
        break
      case 'voiceReplies':
        if (!['off', 'voice', 'always'].includes(value)) return { error: 'bad_value', key }
        break
      case 'voiceEngine':
        if (value !== 'system' && value !== 't3') return { error: 'bad_value', key }
        break
      case 'voiceName':
      case 'voiceModel':
        if (typeof value !== 'string' || value.length > 160 || /[\u0000-\u001f\u007f]/.test(value)) return { error: 'bad_value', key }
        break
      case 'voiceSpeed':
        if (typeof value !== 'number' || !(value >= 0.75 && value <= 1.5)) return { error: 'bad_value', key }
        break
      case 'view':
        if (value !== 'flat' && value !== 'topic') return { error: 'bad_value', key }
        break
      case 'lang':
      case 'uiLang':
        if (value !== null && value !== 'de' && value !== 'en') return { error: 'bad_value', key }
        break
      case 'timeZone':
        if (value !== null) {
          try {
            new Intl.DateTimeFormat('en', { timeZone: String(value) })
          } catch {
            return { error: 'bad_value', key }
          }
        }
        break
      case 'quiet': {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'bad_value', key }
        for (const [k, v] of Object.entries(value)) {
          if (k === 'enabled' || k === 'approvalsLoud') {
            if (typeof v !== 'boolean') return { error: 'bad_value', key: `quiet.${k}` }
          } else if (k === 'from' || k === 'to') {
            if (minutesOf(v) === null) return { error: 'bad_value', key: `quiet.${k}` }
          } else return { error: 'unknown_setting', key: `quiet.${k}` }
        }
        break
      }
    }
    out[key] = value
  }
  return { settings: out }
}

/** The PairingRepo lib/pairing.mjs needs, on top of the store (owner table, kv, pair_attempts). */
export function storePairingRepo(store) {
  const toOwner = row => row
    ? { userId: row.user_id, chatId: row.chat_id, name: row.name ?? null, username: row.username ?? null, pairedAt: row.paired_at, pairedVia: row.paired_via }
    : null
  const attempts = () => {
    const list = store.kvGet(KV_PAIR_ATTEMPTS, [])
    return Array.isArray(list) ? list : []
  }
  return {
    loadSession: () => store.kvGet(KV_PAIR_SESSION, null),
    saveSession: s => store.kvSet(KV_PAIR_SESSION, s ?? null),
    // The limits are computed from this list (pairing.mjs); the table row is for the panel ("2 attempts from @x").
    addAttempt: a => {
      store.kvSet(KV_PAIR_ATTEMPTS, [...attempts(), { fromId: a.fromId, at: a.at, ok: !!a.ok }])
      try {
        store.recordPairAttempt({ from_id: a.fromId, ok: !!a.ok, at: a.at, via: 'code' })
      } catch {}
    },
    attemptsSince: since => attempts().filter(a => a.at >= since),
    pruneAttempts: before => store.kvSet(KV_PAIR_ATTEMPTS, attempts().filter(a => a.at >= before)),
    getOwner: () => toOwner(store.getOwner()),
    setOwner: o => {
      if (!o) store.clearOwner()
      else store.setOwner({ user_id: o.userId, chat_id: o.chatId, name: o.name ?? null, username: o.username ?? null, paired_at: o.pairedAt, paired_via: o.pairedVia })
    },
    tx: fn => store.tx(fn),
  }
}

/** A logger object every lib module accepts; lines are redacted, kept for diagnostics, warnings go to the console. */
function makeLogger({ sink, tokens }) {
  const lines = []
  const emit = (level, message) => {
    let text = typeof message === 'string' ? message : message?.stack ?? String(message)
    for (const token of tokens()) text = redactToken(text, token)
    text = redactToken(text)
    lines.push(`${new Date().toISOString()} ${level} ${text}`)
    if (lines.length > LOG_LINES) lines.splice(0, lines.length - LOG_LINES)
    try {
      if (sink) sink(level, text)
      else if (level === 'warn' || level === 'error') console.error(`[void] telegram ${level}: ${text}`)
    } catch {}
  }
  return {
    lines,
    debug: m => emit('debug', m),
    info: m => emit('info', m),
    warn: m => emit('warn', m),
    error: m => emit('error', m),
  }
}

/**
 * @param {object} deps
 * @param {string} deps.dataDir                    <paths.void>/telegram (ctx.paths.data)
 * @param {string} deps.t3Home                     ctx.paths.base (Void Code's data folder)
 * @param {() => boolean} [deps.enabled]           the extension's switch
 * @param {(id: string) => boolean|undefined} [deps.option]  the host's on/off options (keepAwake, quietHours)
 * @param {NodeJS.ProcessEnv} [deps.env]
 * @param {string} [deps.platform]
 * @param {string} [deps.electron]                process.versions.electron: on Linux only the server of the app itself runs this
 * @param {{ now(): number, setTimeout: Function, clearTimeout: Function }} [deps.clock]
 * @param {(level: string, line: string) => void} [deps.logSink]   default: warnings and errors to the console
 * @param {{ save(v: unknown): Promise<void>, load(): Promise<any>, remove(): Promise<void> }} [deps.secrets]
 * @param {typeof createBotApi} [deps.createApi]
 * @param {(opts: object) => any} [deps.createT3]   default createT3Client
 * @param {object} [deps.t3Options]               passed to createT3Client (binPath, execPath, timing)
 * @param {string} [deps.pcName]
 * @param {string} [deps.storeFile]
 * @param {Partial<typeof DEFAULT_SERVICE_TIMING>} [deps.timing]
 * @param {{ poller?: object, outbox?: object, notifier?: object, watcher?: object, live?: object, pinbar?: object }} [deps.libTiming]
 * @param {object} [deps.random]                   pairing's random source (tests)
 * @param {number} [deps.port]                     default servicePort('telegram')
 * @param {ReturnType<typeof createVoice>} [deps.voice]  voice messages (tests); default lib/voice.mjs on T3 and Windows
 */
export function createTelegramService(deps) {
  const {
    dataDir,
    t3Home,
    enabled = () => false,
    option = () => undefined,
    env = process.env,
    platform = process.platform,
    electron = process.versions.electron,
    clock = realClock,
    createApi = createBotApi,
    createT3 = opts => createT3Client(opts),
    t3Options = {},
    libTiming = {},
  } = deps
  if (!dataDir || !t3Home) throw new TypeError('createTelegramService needs dataDir and t3Home')
  const T = { ...DEFAULT_SERVICE_TIMING, ...deps.timing }
  const now = () => clock.now()
  const pcName = deps.pcName ?? (env.COMPUTERNAME || os.hostname() || 'PC')
  const baseUrl = env.VOID_TELEGRAM_BASE_URL || 'https://api.telegram.org'
  const secrets = deps.secrets ?? createSecrets({ dir: dataDir, platform, electron })
  /** Windows and Void Code's app on Linux; not a server in the WSL or one without the app. */
  const supported = ownApp({ platform, electron }) || !!deps.secrets
  /** The token lies in the user's keyring, which may be missing or locked for a while and come back by itself. */
  const inKeyring = ownLinux({ platform, electron })
  const storeFile = deps.storeFile ?? path.join(dataDir, 'state.sqlite')
  const configFile = path.join(dataDir, 'config.json')
  const tokenFile = path.join(dataDir, 'token')
  const inboxDir = path.join(dataDir, 'inbox')
  const voiceDir = path.join(dataDir, 'voice')

  let secret = null // { botToken, installSecret } once loaded; never leaves this closure
  let secretsError = null
  let secretsLoaded = null // promise
  let secretsTimer = null
  const log = makeLogger({ sink: deps.logSink, tokens: () => [secret?.botToken].filter(Boolean) })

  // ---- process-level state ----
  let role = 'starting' // starting | active | standby | off
  let server = null
  let standbyTimer = null
  let presenceToken = null
  let presenceByWindow = false
  let stopped = false
  let setupUntil = 0
  let wizardRequest = null
  let verified = { at: 0, ok: null, bot: null, error: null }
  let lastBotSetup = null

  /** @type {ReturnType<typeof openStore>|null} */
  let store = null
  let pairing = null
  let pairingPepper = null
  /** Everything that only exists while polling / connected. */
  const engine = {
    api: null,
    apiToken: null,
    outbox: null,
    poller: null,
    t3: null,
    watcher: null,
    requests: null,
    notifier: null,
    responder: null,
    commands: null,
    pollerState: { state: 'off', reason: null, since: now(), error: null },
    onlineSince: null,
    firstRoundAt: null,
    notifying: false,
    handledSinceStart: 0,
    offlineSent: false,
    offlineAt: 0,
    offlinePending: false,
    responderRunning: false,
    unwatch: null,
    outboxPaused: null,
    backAgainTimer: null,
  }
  let voiceEngine = deps.voice ?? null
  let reconciling = Promise.resolve()
  let setupTimer = null
  let cleanupTimer = null
  let intake = Promise.resolve()
  const recent = [] // the owner's last messages, for the router's double-send rule
  const rate = { messages: [], media: [], noticeAt: 0 }

  // ---- config.json (settings) ----

  function readConfig() {
    try {
      const doc = JSON.parse(fs.readFileSync(configFile, 'utf8'))
      return doc && typeof doc === 'object' && doc.settings && typeof doc.settings === 'object' ? doc.settings : {}
    } catch {
      return {}
    }
  }
  let config = readConfig()
  function writeConfig(next) {
    fs.mkdirSync(dataDir, { recursive: true })
    const tmp = `${configFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, settings: next }, null, 2) + '\n')
    fs.renameSync(tmp, configFile)
    config = next
  }

  /**
   * The bot's language: the panel's choice, else Void Code's window language (the server cannot see it; the panel
   * reports it as the setting uiLang), else German.
   */
  const lang = () => resolveLang(config.lang ?? config.uiLang ?? 'de')
  const keepAwakeWanted = () => (typeof config.keepAwake === 'boolean' ? config.keepAwake : option('keepAwake') !== false)
  function notifierSettings() {
    const quiet = { ...(config.quiet ?? {}) }
    if (typeof quiet.enabled !== 'boolean' && typeof option('quietHours') === 'boolean') quiet.enabled = option('quietHours')
    let mutedUntil = null
    try {
      mutedUntil = store ? Number(store.kvGet(KV.muted, 0)) || null : null
    } catch {}
    return resolveSettings({ ...config, ...(systemVoiceSupported(platform) ? {} : { voiceEngine: 't3' }), quiet, lang: lang(), mutedUntil })
  }

  // ---- small helpers ----

  function safe(fn, fallback = null) {
    try {
      return fn()
    } catch {
      return fallback
    }
  }
  const event = (action, detail) => safe(() => store?.logEvent({ action, actor: 'service', channel: 'telegram', detail: detail ?? null }))
  const owner = () => safe(() => store?.getOwner() ?? null)
  const botRow = () => safe(() => store?.getBot() ?? null)
  const masked = () => {
    const id = botRow()?.bot_id ?? (secret?.botToken ? Number(String(secret.botToken).split(':')[0]) : null)
    return secret?.botToken ? `${id ?? ''}:••••` : null
  }
  const canPoll = () => pollingAllowed(env)
  const setupActive = () => now() < setupUntil || Boolean(safe(() => pairing?.status().session))
  function touchSetup() {
    setupUntil = now() + T.setupGraceMs
    if (setupTimer) clock.clearTimeout(setupTimer)
    setupTimer = clock.setTimeout(() => {
      setupTimer = null
      void reconcile()
    }, T.setupGraceMs + 50)
    setupTimer?.unref?.()
  }

  // ---- secrets ----

  // Failures worth another try (a busy logon, PowerShell slow to start): the next caller tries again. Only a
  // secret that really cannot be decrypted here (another Windows account or PC) or a damaged file is final.
  const SECRET_FINAL = new Set(['decrypt_failed', 'bad_file', 'bad_entry', 'unsupported_platform'])
  let secretsRetryAt = 0

  /** Whether a bot was set up here: then its token has to be somewhere, also when a locked keyring does not say so. */
  const hasBot = () => safe(() => role === 'active' && fs.existsSync(storeFile) && !!ensureStore().getBot()?.bot_id, false)

  /** `again`: the user asked for it just now, so a locked keyring may ask for its password once more. */
  function loadSecrets({ force = false, again = false } = {}) {
    if (force) {
      secretsLoaded = null
      secretsRetryAt = 0
    }
    if (secretsLoaded && secretsError && !SECRET_FINAL.has(secretsError) && now() >= secretsRetryAt) secretsLoaded = null
    secretsLoaded ??= (async () => {
      secretsRetryAt = Infinity // not a second time while this one still waits
      try {
        // A keyring only asks for its password when Telegram Remote is meant to run.
        const value = await (inKeyring ? secrets.load({ ask: again ? 'again' : enabled() ? 'once' : 'never', stored: hasBot() }) : secrets.load())
        if (value && typeof value === 'object' && typeof value.botToken === 'string') {
          secret = { botToken: value.botToken, installSecret: typeof value.installSecret === 'string' && value.installSecret ? value.installSecret : null }
          if (!secret.installSecret) {
            secret.installSecret = crypto.randomBytes(32).toString('hex')
            await secrets.save(secret, { stored: true })
          }
        }
        secretsError = null
      } catch (error) {
        // A secret from another Windows user or PC, a blocked PowerShell: the panel says so; nothing polls.
        secretsError = String(error?.code ?? 'failed')
        secretsRetryAt = now() + T.secretRetryMs
        log.warn(`the stored token could not be read (${secretsError})${SECRET_FINAL.has(secretsError) ? '' : '; trying again later'}`)
        followKeyring()
      }
    })()
    return secretsLoaded
  }

  const keyringWaits = () => inKeyring && !!secretsError && !SECRET_FINAL.has(secretsError)

  /** Nobody tells us when a keyring appears or is unlocked: while Telegram Remote is on, look now and then. */
  function followKeyring() {
    if (secretsTimer || !keyringWaits() || !enabled() || stopped) return
    secretsTimer = clock.setTimeout(() => {
      secretsTimer = null
      if (!stopped) void lookAgain()
    }, T.secretRetryMs + 50)
    secretsTimer?.unref?.()
  }
  async function lookAgain() {
    await loadSecrets()
    if (!secretsError && !stopped) await reconcile()
  }

  // ---- store, pairing ----

  function ensureStore() {
    if (store) return store
    fs.mkdirSync(dataDir, { recursive: true })
    store = openStore(storeFile, { clock, log })
    // The one owner of request transitions, shared by the watcher's bookkeeping, the notifier and the responder.
    engine.requests = createRequests({ store, clock, log })
    return store
  }

  function ensurePairing() {
    ensureStore()
    const pepper = secret?.installSecret ?? null
    if (pairing && pairingPepper === pepper) return pairing
    pairingPepper = pepper
    pairing = createPairing({ repo: storePairingRepo(store), clock, log, ...(pepper ? { pepper } : {}), ...(deps.random ? { random: deps.random } : {}) })
    return pairing
  }

  // ---- the engine ----

  function apiFor(token) {
    // The last line of defence for a test copy: no client for a real Bot API exists there at all.
    if (!canPoll()) throw Object.assign(new Error('a test copy of Void Code never talks to the real Bot API'), { code: 'test_copy' })
    if (engine.api && engine.apiToken === token) return engine.api
    engine.api = createApi({ token, baseUrl, fetch: deps.fetch ?? globalThis.fetch, log })
    engine.apiToken = token
    return engine.api
  }

  const wantPoll = () => role === 'active' && canPoll() && !!secret?.botToken && !!botRow()?.bot_id && (enabled() || setupActive())
  const wantT3 = () => wantPoll() && !!owner() && (enabled() || setupActive())
  const wantNotify = () => wantPoll() && enabled() && !!owner()

  /** Starts and stops the parts so that they match wantPoll/wantT3/wantNotify. Serialized; never throws. */
  function reconcile() {
    reconciling = reconciling.then(async () => {
      if (stopped) return
      try {
        await reconcileNow()
      } catch (error) {
        log.error(`reconcile failed: ${error?.stack ?? error}`)
      }
    })
    return reconciling
  }

  async function reconcileNow() {
    if (role !== 'active') return
    ensureStore()
    if (wantPoll()) await startPolling()
    else await stopPolling()
    if (wantT3()) startT3()
    else await stopT3()
    if (wantNotify()) startNotifying()
    else stopNotifying()
  }

  const images = () => (engine.images ??= createImageRenderer({ log }))

  async function startPolling() {
    const token = secret.botToken
    if (engine.poller && engine.apiToken === token) return
    if (engine.poller) await stopPolling()
    const api = apiFor(token)
    engine.api = api
    // A crash between taking a row and finishing it leaves it 'processing': hand it over again. T3 dedupes the
    // commands by commandId (from update_id), so a second pass cannot answer twice.
    for (const row of safe(() => store.listInbound({ state: 'processing' }), [])) store.transitionInbound(row.update_id, 'processing', 'new')
    ensureResponder()
    engine.outbox = createOutbox({
      store,
      api,
      clock,
      log,
      timing: libTiming.outbox,
      // Image cards (C1, C2) are drawn when they are sent; the worker starts on the first and ends when idle.
      renderImage: spec => images().render(spec),
      // The tab view (E1): a thread's messages go to its forum topic, created with its first message.
      resolveTopic: row => topicFor(row),
      hooks: {
        onTopicGone: row => safe(() => engine.topics?.onGone(row)),
        onSent: onOutboxSent,
        onFailed: onOutboxFailed,
        onState: status => {
          engine.outboxPaused = status?.paused ?? null
        },
      },
    })
    engine.poller = createPoller({
      store,
      api,
      clock,
      log,
      timing: libTiming.poller,
      onUpdates: (rows, meta) => takeIn(rows, meta),
      onState: onPollerState,
    })
    engine.onlineSince = Math.floor(now() / SECOND) * SECOND
    engine.firstRoundAt = null
    engine.handledSinceStart = 0
    engine.outbox.start()
    startResponder()
    engine.pinbar?.start()
    engine.topics?.start()
    if (notifierSettings().view === 'topic') engine.topics?.applyMode(true).catch(() => {})
    engine.poller.start()
    log.info(`polling started (bot ${botRow()?.bot_id ?? '?'})`)
    scheduleCleanup()
  }

  async function stopPolling() {
    const { poller, outbox } = engine
    engine.poller = null
    if (engine.backAgainTimer) clock.clearTimeout(engine.backAgainTimer)
    engine.backAgainTimer = null
    engine.pollerState = { state: 'off', reason: null, since: now(), error: null }
    // Order matters: no new updates first, then the ones in hand finish (their answers still reach the outbox),
    // then the outbox stops.
    if (poller) await poller.stop().catch(() => {})
    await intake.catch(() => {})
    if (engine.responder) {
      engine.responderRunning = false
      await engine.responder.stop()
    }
    engine.pinbar?.stop()
    engine.topics?.stop()
    engine.api = null
    engine.outbox = null
    if (outbox) await outbox.stop().catch(() => {})
    await engine.images?.stop().catch(() => {})
  }

  function startT3() {
    if (engine.t3) return
    engine.t3 = createT3({ paths: { t3: t3Home, data: dataDir }, log, ...t3Options })
    engine.watcher = createWatcher({
      t3: engine.t3,
      clock,
      log,
      memory: createKvMemory(store),
      seed: id => engine.requests.openKeys(id),
      // The bridge of Cloud Sync in T3's server (cloudsync/VoidSyncBridge.ts), which runs in this process.
      isMuted: deps.isMuted ?? ((threadId, runId) => globalThis[Symbol.for('void.cloud-sync.v1')]?.isMuted(threadId, runId) === true),
      timing: libTiming.watcher,
    })
    // One listener for the watcher's whole life. The watcher reports a request once (its first snapshot is the
    // baseline, and the T3 client does not replay a snapshot to a late listener), so it must never run without
    // one: while the notifier is off (setup with the switch still off) the store's bookkeeping still follows T3,
    // and startNotifying() sends the cards of what is still open.
    engine.unwatch = engine.watcher.on(onWatcherEvent)
    engine.t3.start()
    engine.watcher.start()
  }

  function onWatcherEvent(e) {
    if (engine.notifier) return engine.notifier.handleEvent(e)
    // Not notifying: no card, no done card. Requests are still opened and closed in the store (cards in state
    // 'created' wait for startNotifying); a card that was already out stays as it is until a tap finds it closed.
    try {
      if (!engine.requests || !e?.type) return
      const effects = engine.requests.apply(e)
      for (const eff of effects) {
        if (eff?.type === 'closed' && eff.request) safe(() => store.cancelOutbox({ request_id: Number(eff.request.id) }))
        // The detail lives in memory only; its card texts go to the store for the card sent later.
        else if (eff?.detail && eff.request) storeCardInputs(store, eff.request, eff.detail)
      }
      if (e.type === 'thread.removed') safe(() => store.releaseThread(e.threadId))
    } catch (error) {
      log.warn(`watcher event ${e?.type} failed: ${error?.message ?? error}`)
    }
  }

  async function stopT3() {
    stopNotifying()
    const { t3, watcher } = engine
    engine.t3 = null
    engine.watcher = null
    safe(() => engine.unwatch?.())
    engine.unwatch = null
    if (watcher) await Promise.resolve(safe(() => watcher.stop())).catch(() => {})
    // The responder keeps running (it reads engine.t3 through a proxy): without T3 its answers fail as "offline",
    // which it turns into honest receipts instead of silence.
    if (t3) await t3.stop().catch(() => {})
  }

  function startNotifying() {
    if (engine.notifying || !engine.watcher) return
    engine.notifier = createNotifier({
      store,
      requests: engine.requests,
      watcher: engine.watcher,
      clock,
      log,
      settings: notifierSettings,
      timing: libTiming.notifier,
      liveTiming: libTiming.live,
      // The live card's task list: Claude's tasks, Codex' plan (T3 keeps both as todo lists).
      plans: threadId => engine.t3.getThreadProjection(threadId, ['plans', 'runs']),
      // The numbers of a finished run (lib/donecard.mjs).
      read: (threadId, fields) => engine.t3.getThreadProjection(threadId, fields),
      limits: o => engine.t3.getUsageLimits(o),
      drawable: spec => images().svg(spec) !== null,
      speak: o => void speakAnswer(o),
      // The notifier writes rows straight into the store; the outbox has to be told to look.
      enqueue: row => {
        const r = store.enqueue(row)
        engine.outbox?.kick()
        return r
      },
    })
    engine.notifier.start()
    engine.notifying = true
    // Requests that opened while nobody notified (setup, switch off and on) still wait for their card. The notifier
    // decides as for a new one (held while the user is at the PC in mode "away"); their texts come from the store.
    const waiting = safe(() => store.listOpenRequests({ states: ['created'] }), []) ?? []
    if (waiting.length) engine.notifier.applyEffects(waiting.map(r => ({ type: 'opened', request: r, detail: null, created: false, reopened: false })))
    // The bot's profile says the PC is active again; after an offline time the chat hears "Wieder da".
    void setShortDescription(true)
    if (safe(() => store.kvGet(KV_OFFLINE, null))) engine.offlinePending = true
    engine.offlineSent = false
    if (engine.offlinePending && engine.firstRoundAt) scheduleBackAgain()
    event('notify.start')
  }

  function stopNotifying() {
    if (!engine.notifying) return
    engine.notifying = false
    safe(() => engine.notifier?.stop())
    engine.notifier = null
  }

  /**
   * The responder and commands exist once the poller ran; they are built once and never rebuilt (a rebuild would
   * drop a claim in flight and run two serial chains at once). What changes is read through getters: T3 through
   * a proxy onto engine.t3 (or "offline"), the language and the time zone through functions.
   */
  function ensureResponder() {
    if (engine.responder) return
    // Sends go to whatever outbox runs now; with none (polling stopped) there is nobody to send to anyway.
    const sink = outboxSink({
      enqueue: entry => {
        if (!engine.outbox) throw new Error('telegram is not polling')
        return engine.outbox.enqueue(entry)
      },
    })
    let commands = null
    const live = threadId => safe(() => engine.watcher?.liveState(threadId) ?? null)
    const timeZone = () => notifierSettings().timeZone
    engine.responder = createResponder({
      store,
      t3: t3Proxy,
      requests: engine.requests,
      outbox: sink,
      clock,
      log,
      lang,
      getSnapshot: () => snapshot(),
      live,
      media: { save: saveMedia },
      commands: { handle: (...a) => commands.handle(...a) },
      cards: { fullAnswer: sendFullAnswer },
      pinRequired: () => false,
      detail: detailOf,
      fullAccess: threadId => safe(() => engine.watcher?.thread(threadId)?.runtimeMode) === 'full-access',
      timeZone,
    })
    commands = createCommands({
      store,
      t3: t3Proxy,
      responder: engine.responder,
      outbox: sink,
      clock,
      log,
      lang,
      // Through ensurePairing: the instance changes when the install secret (the pepper) arrives.
      pairing: { handleMessage: m => ensurePairing().handleMessage(m) },
      live,
      status: statusForCommands,
      runOf: threadId => engine.watcher?.thread(threadId) ?? null,
      detail: detailOf,
      cards: { fullAnswer: sendFullAnswer },
      timeZone,
      onFocus: () => engine.pinbar?.poke(),
      onStart: () => engine.pinbar?.repin(),
      imageCards: () => notifierSettings().imageCards === true,
    })
    engine.commands = commands
    // The pinned line ("✍️ 🟠 Login-Refactor") follows the conversation partner the router uses.
    engine.pinbar = createPinBar({
      store,
      outbox: sink,
      clock,
      lang,
      partner: () => conversationPartner(snapshot()),
      refOf: threadId => threadRef(store.getThreadLink(threadId), threadId),
      // In the tab view the tab says whom one writes to; the line would only repeat it.
      enabled: () => !!engine.outbox && !!owner() && notifierSettings().view !== 'topic',
      // What is pinned in the chat now: a cleared chat drops the line without telling the bot.
      pinnedId: async chatId => {
        const api = engine.api
        if (!api) return undefined
        const chat = await api.call('getChat', { chat_id: chatId })
        return Number.isSafeInteger(chat?.pinned_message?.message_id) ? chat.pinned_message.message_id : null
      },
      timing: libTiming.pinbar,
    })
    engine.topics = createTopics({
      store,
      api: () => engine.api,
      clock,
      log: (level, msg) => log[level]?.(msg),
      wanted: () => notifierSettings().view === 'topic' && !!engine.api,
      owner,
      threadRef: (threadId, link) => threadRef(link ?? store.getThreadLink(threadId), threadId),
      liveOf: threadId => live(threadId),
    })
  }

  // The responder's timers commit held messages (the 5 s window) and expire pickers; they run while we poll.
  function startResponder() {
    if (engine.responderRunning || !engine.responder) return
    engine.responder.start()
    engine.responderRunning = true
  }


  // Without a T3 connection (setup, extension off) the responder still needs a t3; every call fails as "offline",
  // which the responder turns into an honest receipt instead of a silent drop.
  const offlineT3 = {
    state: 'offline',
    async dispatch() {
      throw Object.assign(new Error('T3 is not connected'), { code: 'offline' })
    },
    async getThreadProjection() {
      throw Object.assign(new Error('T3 is not connected'), { code: 'offline' })
    },
    async getUsageLimits() {
      throw Object.assign(new Error('T3 is not connected'), { code: 'offline' })
    },
    async http() {
      throw Object.assign(new Error('T3 is not connected'), { code: 'offline' })
    },
  }

  /** Voice messages both ways (lib/voice.mjs): T3's speech recognition in, the Windows voices (there) or T3's out. */
  function voice() {
    voiceEngine ??= createVoice({
      t3: { http: (...a) => (engine.t3 ?? offlineT3).http(...a) },
      systemVoice: createSystemVoice({ dir: voiceDir, platform, env, log: (level, m) => log[level]?.(m) }),
      dir: voiceDir,
      settings: () => notifierSettings(),
      log: (level, m) => log[level]?.(m),
      now,
    })
    return voiceEngine
  }
  /** What the responder and commands hold: always the T3 of this moment. */
  const t3Proxy = {
    get state() {
      return (engine.t3 ?? offlineT3).state
    },
    dispatch: (...a) => (engine.t3 ?? offlineT3).dispatch(...a),
    getThreadProjection: (...a) => (engine.t3 ?? offlineT3).getThreadProjection(...a),
    getUsageLimits: (...a) => (engine.t3 ?? offlineT3).getUsageLimits(...a),
  }

  function statusForCommands() {
    const s = notifierSettings()
    const p = safe(() => engine.notifier?.presence() ?? null)
    const quietUntil = safe(() => quietEnd(now(), s.quiet, s.timeZone)) ?? null
    return {
      presence: p?.state ?? 'unknown',
      mode: s.mode,
      // From and to the same means never.
      quiet: s.quiet.enabled && s.quiet.from !== s.quiet.to ? { from: s.quiet.from, to: s.quiet.to, active: quietUntil !== null } : null,
      quietUntil,
      doneToday: safe(() => doneToday(engine.watcher?.threads(), now(), s.timeZone)) ?? 0,
    }
  }

  // ---- outbox hooks ----

  /**
   * The tab a message goes to in the tab view: its thread's tab (created with the thread's first message), or for a
   * message without a thread (a command's answer) the tab of the message it answers. Null: flat.
   */
  async function topicFor(row) {
    if (!engine.topics?.active()) return null
    if (row.thread_id) return engine.topics.ensure(row.thread_id)
    const mid = row.payload_json?.params?.reply_parameters?.message_id
    if (!Number.isSafeInteger(mid)) return null
    const t = safe(() => store.inboundByMessage(row.chat_id, mid)?.topic_id) ?? safe(() => store.getSent(row.chat_id, mid)?.topic_id)
    return Number.isSafeInteger(t) ? t : null
  }

  function onOutboxSent(row, info) {
    safe(() => applySentLink(store, row, info))
    // The pinned line: its own sends report here; any other message may have changed the conversation partner.
    if (safe(() => engine.pinbar?.onSent(row, info), false)) return
    if (row.kind === 'live') {
      safe(() => engine.notifier?.onLiveSent(row, info))
      return
    }
    if (['card', 'done', 'final', 'reaction', 'receipt', 'picker'].includes(row.kind)) engine.pinbar?.poke()
    // Request cards the notifier queued (dedupe "card:<id>") report back, so the request knows its card message.
    if (row.kind === 'card' && /^card:/.test(row.dedupe_key ?? '') && /^send/.test(row.payload_json?.method ?? '')) {
      const mid = (info?.messageIds ?? []).at(-1)
      if (!Number.isSafeInteger(mid)) return
      // The notifier stops before the outbox (shutdown, switch off), and stop() lets a card in flight finish: its
      // answer still has to reach the store, or the request stays 'queued' without a message id and a tap on the
      // card that is on the phone finds nothing. Without a notifier a card closed meanwhile keeps its buttons
      // until a tap finds the request closed (as in onWatcherEvent).
      if (engine.notifier) engine.notifier.onCardSent(row.request_id, mid)
      else safe(() => engine.requests?.cardSent(row.request_id, mid))
    }
    // The request changed while this card was on its way: a yes to it does not count, and it is brought up to date.
    if (row.kind === 'card' && /^send/.test(row.payload_json?.method ?? '') && safe(() => cardArrived(store, row, (info?.messageIds ?? []).at(-1)), false)) {
      engine.notifier?.refreshCard(row.request_id)
    }
  }

  function onOutboxFailed(row, info) {
    if (safe(() => engine.pinbar?.onFailed(row), false)) return
    if (row.kind === 'live') {
      safe(() => engine.notifier?.onLiveFailed(row))
      return
    }
    if (row.kind === 'card' && /^card:/.test(row.dedupe_key ?? '')) {
      if (engine.notifier) engine.notifier.onCardFailed(row.request_id, { final: true })
      else safe(() => engine.requests?.cardFailed(row.request_id, { final: true }))
    }
    if (info?.reason === 'blocked' && row.chat_id === owner()?.chat_id) safe(() => store.kvSet(KV_BLOCKED, now()))
  }

  function onPollerState(e) {
    engine.pollerState = e
    if (e.state === 'polling') {
      safe(() => store.kvDelete(KV_BLOCKED))
      if (!engine.firstRoundAt) {
        engine.firstRoundAt = now()
        if (engine.offlinePending && engine.notifying) scheduleBackAgain()
      }
    }
    if (e.state === 'unauthorized') verified = { at: now(), ok: false, bot: verified.bot, error: 'unauthorized' }
    event('poller.state', { state: e.state, reason: e.reason })
  }

  function scheduleBackAgain() {
    if (engine.backAgainTimer) return
    engine.backAgainTimer = clock.setTimeout(() => {
      engine.backAgainTimer = null
      backAgain()
    }, T.backAgainDelayMs)
    engine.backAgainTimer?.unref?.()
  }

  /** "Wieder da – n Nachrichten nachgeholt" after an offline time; "older ones expired" after more than a day. */
  function backAgain() {
    const offline = safe(() => store.kvGet(KV_OFFLINE, null))
    engine.offlinePending = false
    if (!offline) return
    safe(() => store.kvDelete(KV_OFFLINE))
    const o = owner()
    if (!o || !engine.outbox) return
    const expired = Number.isFinite(offline.at) && now() - offline.at > DAY
    safe(() => engine.outbox.enqueue({ chatId: o.chat_id, kind: 'info', payload: onlineAgain({ lang: lang(), caughtUp: engine.handledSinceStart, expired }), dedupeKey: 'back-again' }))
    event('online.again', { caughtUp: engine.handledSinceStart })
  }

  // ---- intake: every stored update passes here exactly once ----

  function takeIn(rows) {
    for (const row of rows) {
      intake = intake.then(() => processRow(row)).catch(error => log.error(`intake failed for update ${row?.update_id}: ${error?.stack ?? error}`))
    }
    return intake
  }

  async function processRow(row) {
    if (!store || !safe(() => store.transitionInbound(row.update_id, 'new', 'processing'), false)) return
    let result = { state: 'done' }
    try {
      result = (await handleUpdate(row.payload_json ?? {}, row)) ?? result
    } catch (error) {
      log.error(`update ${row.update_id} failed: ${error?.stack ?? error}`)
      result = { state: 'failed' }
    }
    engine.handledSinceStart++
    engine.pinbar?.poke()
    safe(() => store.updateInbound(row.update_id, {
      state: result.state ?? 'done',
      route_level: result.level ?? null,
      target_thread: result.threadId ?? null,
      target_request: Number.isSafeInteger(Number(result.requestId)) && result.requestId != null ? Number(result.requestId) : null,
    }))
  }

  /** Answers a tap's spinner without routing it (strangers, extension off). */
  function answerTap(cb, text) {
    const chatId = cb?.message?.chat?.id ?? cb?.from?.id
    if (!cb?.id || !Number.isSafeInteger(chatId) || !engine.outbox) return
    safe(() => engine.outbox.answerCallback(chatId, cb.id, text ? { text } : {}))
  }

  function reply(chatId, msg, { replyTo = null, kind = 'info' } = {}) {
    if (!engine.outbox || !msg) return
    const params = { text: msg.text, parse_mode: msg.parse_mode ?? 'HTML', disable_notification: msg.disable_notification !== false }
    if (msg.reply_markup) params.reply_markup = msg.reply_markup
    if (replyTo) params.reply_parameters = { message_id: replyTo, allow_sending_without_reply: true }
    safe(() => engine.outbox.enqueue({ chatId, kind, payload: { method: 'sendMessage', params } }))
  }

  async function handleUpdate(update) {
    const o = owner()
    const cb = update.callback_query ?? null
    const msg = update.message ?? update.edited_message ?? null
    const from = cb?.from ?? msg?.from ?? update.my_chat_member?.from ?? null
    const chat = cb?.message?.chat ?? msg?.chat ?? update.my_chat_member?.chat ?? null
    const isOwner = !!o && !!from && !!chat && chat.type === 'private' && from.is_bot !== true && from.id === o.user_id && chat.id === o.chat_id

    if (update.my_chat_member) return onMembership(update.my_chat_member, isOwner)

    // A group or channel never gets anything; Void Code leaves it (can_join_groups=false keeps most out).
    if (chat && chat.type !== 'private') {
      if (cb) answerTap(cb)
      leaveChat(chat.id)
      return { state: 'ignored' }
    }

    // "Ist das dein Bot?" from an import: only the chat id from the file may answer, checked by pairing.mjs.
    if (cb) {
      const data = decodeCallback(cb.data)
      if (data?.kind === CB.takeover) return onTakeoverTap(cb, data)
    }

    // Pairing: every message from someone who is not the owner, and the owner's own while a window is open.
    if (update.message && typeof msg?.text === 'string' && (!isOwner || safe(() => ensurePairing().status().session))) {
      const outcome = safe(() => ensurePairing().handleMessage({ from, chat, text: msg.text }), { handled: false })
      if (outcome?.handled) {
        const answer = pairingReply(outcome, lang())
        if (answer) reply(chat.id, answer, { replyTo: msg.message_id })
        event('pairing.message', { kind: outcome.kind })
        return { state: 'pairing' }
      }
    }

    if (!isOwner) return onStranger(update, from, chat, cb)

    if (!enabled()) {
      // Paired, but the extension is off (setup still open): nothing goes to a thread.
      if (cb) answerTap(cb)
      return { state: 'ignored' }
    }

    if (msg && !cb && update.message) {
      const limited = overLimit(msg)
      if (limited) {
        if (now() - rate.noticeAt > MINUTE) {
          rate.noticeAt = now()
          reply(chat.id, notice({ lang: lang(), key: 'c.tooMany' }), { replyTo: msg.message_id })
        }
        return { state: 'dropped' }
      }
    }

    if (update.message && msg?.voice?.file_id && !cb) await hearVoice(msg, chat.id)

    const result = route(update, snapshot())
    const out = await engine.responder.handle(result, update)
    if (update.message && msg) {
      recent.push({ message_id: msg.message_id, text: msg.text ?? msg.caption ?? '', date: (msg.date ?? 0) * SECOND, reply_to_mid: msg.reply_to_message?.message_id ?? null })
      if (recent.length > 20) recent.splice(0, recent.length - 20)
    }
    const target = result.target ?? {}
    return {
      state: inboundState(target, out),
      level: result.level ?? null,
      threadId: target.threadId ?? null,
      requestId: target.requestId ?? null,
    }
  }

  /** What the update became, for inbound.state (the router reads it back for edits and 3c). */
  function inboundState(target, out) {
    const action = out?.action
    if (action === 'hold' || action === 'joined' || action === 'step') return 'holding'
    if (action === 'parked' || action === 'picker') return 'parked'
    if (action === 'discarded') return 'discarded'
    if (action === 'failed' || action === 'refused') return 'failed'
    if (target.kind === 'ignore' || action === 'ignored' || action === 'stale') return 'ignored'
    return 'delivered'
  }

  function overLimit(msg) {
    const at = now()
    rate.messages = rate.messages.filter(x => at - x < MINUTE)
    rate.media = rate.media.filter(x => at - x < 10 * MINUTE)
    const isMedia = ['photo', 'document', 'voice', 'audio', 'video', 'video_note', 'animation'].some(k => msg[k])
    if (rate.messages.length >= T.maxMessagesPerMinute) return true
    if (isMedia && rate.media.length >= T.maxMediaPer10Min) return true
    rate.messages.push(at)
    if (isMedia) rate.media.push(at)
    return false
  }

  function leaveChat(chatId) {
    if (!Number.isSafeInteger(chatId) || !engine.api) return
    const left = safe(() => store.kvGet(KV_LEFT, []), []) ?? []
    if (left.includes(chatId)) return
    safe(() => store.kvSet(KV_LEFT, [...left, chatId].slice(-200)))
    engine.api.call('leaveChat', { chat_id: chatId }).catch(error => log.info(`leaveChat ${chatId}: ${error?.message ?? error}`))
    event('group.left', { chat: chatId })
  }

  function onMembership(m, isOwner) {
    const status = m?.new_chat_member?.status
    if (m?.chat?.type && m.chat.type !== 'private') {
      if (status === 'member' || status === 'administrator') leaveChat(m.chat.id)
      return { state: 'ignored' }
    }
    if (isOwner) {
      // The owner blocked or restarted the bot in Telegram: the panel shows "Bot wurde in Telegram blockiert".
      if (status === 'kicked') safe(() => store.kvSet(KV_BLOCKED, now()))
      else if (status === 'member') safe(() => store.kvDelete(KV_BLOCKED))
      event('membership', { status })
    }
    return { state: 'done' }
  }

  function onStranger(update, from, chat, cb) {
    // Strangers get no answer at all (plan 5.1); their taps only stop spinning. The owner hears once a day.
    if (cb) answerTap(cb)
    if (!from?.id || from.is_bot) return { state: 'stranger' }
    const noted = safe(() => store.noteStranger({ from_id: from.id, username: from.username ?? null }))
    const o = owner()
    if (noted?.notify && o && engine.outbox && enabled()) {
      reply(o.chat_id, strangerNotice({ lang: lang(), firstName: from.first_name, lastName: from.last_name, username: from.username, count: noted.count }))
    }
    event('stranger', { from: from.id, count: noted?.count ?? null })
    return { state: 'stranger' }
  }

  function onTakeoverTap(cb, data) {
    const result = safe(() => ensurePairing().handleImportAnswer({ from: cb.from, chat: cb.message?.chat, token: data.cardId, choice: data.choice }), { kind: 'ignored' })
    const chatId = cb.message?.chat?.id
    const mid = cb.message?.message_id
    if (result.kind === 'paired') {
      answerTap(cb, t(lang(), 'pair.done'))
      if (Number.isSafeInteger(chatId) && Number.isSafeInteger(mid)) safe(() => engine.outbox.editText(chatId, mid, notice({ lang: lang(), key: 'pair.done' })))
      afterPaired(result.owner, result.previousOwner)
    } else if (result.kind === 'declined') {
      answerTap(cb)
      if (Number.isSafeInteger(chatId) && Number.isSafeInteger(mid)) safe(() => engine.outbox.editText(chatId, mid, notice({ lang: lang(), key: 'pair.expired' })))
    } else answerTap(cb)
    event('pairing.import', { kind: result.kind })
    return { state: 'pairing' }
  }

  /** A new owner: welcome in the chat, bot profile set up, the rest of the engine started. */
  function afterPaired(newOwner, previousOwner) {
    event('pairing.paired', { via: newOwner?.pairedVia ?? null, replaced: !!previousOwner })
    touchSetup()
    if (newOwner?.chatId && engine.outbox) reply(newOwner.chatId, welcomeCard({ lang: lang(), pcName }), { kind: 'info' })
    void setupBot().catch(error => log.warn(`bot setup failed: ${error?.message ?? error}`))
    void reconcile()
  }

  // ---- the router's view of the world ----

  /**
   * The picker lists threads by their handles (thread_link). Links used to appear only once a thread had sent a
   * card, so right after pairing (or for a thread that never asked anything) a free text found no thread at all
   * ("kein Thread wartet" with only "Verwerfen"). The most recently active threads T3 shows get a handle here, so
   * the picker can offer them (plan 5.5: "dann der Rest nach letzter Aktivität"). Archived, deleted and subagent
   * threads stay out; only missing links are created, an existing (or released) one is left as it is.
   */
  function linkRecentThreads() {
    const known = safe(() => engine.watcher?.threads() ?? [], []) ?? []
    const recent = known
      .filter(th => th?.id && !th.archived && !th.deleted && !th.subagent)
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .slice(0, RECENT_LINKS)
    for (const th of recent) {
      if (safe(() => store.getThreadLink(th.id))) continue
      const fields = {}
      if (th.title) fields.title_cache = th.title
      if (th.provider) fields.provider = th.provider
      if (th.projectId) fields.project_id = th.projectId
      if (th.project) fields.project_name = th.project
      try {
        store.ensureThreadLink(th.id, fields)
      } catch (error) {
        log.warn(`no handle for thread ${th.id}: ${error?.message ?? error}`)
      }
    }
  }

  function snapshot() {
    const o = owner()
    const chatId = o?.chat_id ?? null
    if (o) linkRecentThreads()
    const live = id => safe(() => engine.watcher?.liveState(id) ?? null) ?? {}
    const last = chatId != null ? safe(() => store.latestSent(chatId, { loud: true })) : null
    return {
      now: now(),
      owner: o ? { user_id: o.user_id, chat_id: o.chat_id } : null,
      botId: botRow()?.bot_id ?? null,
      locked: !!safe(() => store.kvGet(KV.locked, null)),
      alwaysAsk: config.alwaysAsk === true,
      pinRequired: false,
      onlineSince: engine.onlineSince,
      openRequests: safe(() => store.listOpenRequests().map(toRouterRequest), []),
      requestById: id => safe(() => toRouterRequest(store.getRequest(Number(id)))),
      sentIndex: mid => (chatId != null ? safe(() => store.getSent(chatId, mid)) : null),
      handles: safe(() => store.listThreadLinks().map(l => ({ ...l, project_title: l.project_name, ...live(l.thread_id) })), []),
      pendingInputs: chatId != null ? safe(() => store.listPendingInputs({ chatId }).map(toRouterPending), []) : [],
      inboundIndex: mid => (chatId != null ? safe(() => store.inboundByMessage(chatId, mid)) : null),
      recentInbound: [...recent],
      focus: chatId != null ? safe(() => store.focusHint(chatId)) : null,
      lastLoud: last ? { message_id: last.message_id, thread_id: last.thread_id ?? null, request_id: last.request_id ?? null, at: last.created_at } : null,
      recentCards: chatId != null
        ? safe(() => store.recentSent(chatId, { kinds: ['card'], since: now() - PARTNER_TTL_MS, limit: 8 })
          .filter(r => r.thread_id)
          .map(r => ({ message_id: r.message_id, thread_id: r.thread_id, at: r.created_at })), [])
        : [],
    }
  }

  /** How much of a thread's text may leave the PC: its own setting, else the general one. */
  function detailOf(threadId) {
    const own = store.getThreadLink(threadId)?.detail
    return ['full', 'summary', 'hint'].includes(own) ? own : notifierSettings().detail
  }

  // ---- "📄 Ganze Antwort" on a done card ----

  /**
   * The thread's latest answer in full (render.fullAnswer: formatted parts, or a .md file when it is very long).
   * Read from T3 on demand, never kept: the store holds no agent text. Redacted like every agent text that leaves
   * the PC; the detail level "hint" never offers the button, and a tap from an old card still gets nothing then.
   */
  async function sendFullAnswer(threadId, { chatId } = {}) {
    const o = owner()
    const to = chatId ?? o?.chat_id
    if (!to || !engine.outbox) return { ok: false }
    const link = safe(() => store.getThreadLink(threadId))
    const s = notifierSettings()
    const detail = detailOf(threadId)
    const fail = (key, reason) => {
      reply(to, notice({ lang: lang(), key }))
      return { ok: false, reason }
    }
    if (detail === 'hint') return fail('c.fullUnavailable', 'hint')
    let text = null
    try {
      text = lastAssistantText(await t3Proxy.getThreadProjection(threadId, ['messages', 'turnItems']), null)
    } catch (error) {
      log.info(`full answer for ${threadId}: ${error?.message ?? error}`)
      return fail('c.fullOffline', 'offline')
    }
    if (!text) return fail('c.fullUnavailable', 'empty')
    let markdown
    try {
      markdown = redactSecrets(text).text
    } catch {
      return fail('c.fullUnavailable', 'redaction')
    }
    const info = safe(() => engine.watcher?.thread(threadId) ?? null)
    const thread = {
      provider: info?.provider ?? link?.provider ?? '',
      project: info?.project ?? link?.project_name ?? '',
      title: info?.title ?? link?.title_cache ?? '',
      handle: link?.handle ?? '',
      topicId: link?.topic_id ?? null,
    }
    // One entry for all parts: the outbox keeps them in order under one part group.
    safe(() => engine.outbox.enqueue({ chatId: to, kind: 'info', payload: fullAnswer({ lang: lang(), thread, markdown, view: s.view }), threadId, record: { kind: 'info' } }))
    event('full_answer', { thread: threadId })
    return { ok: true }
  }

  // ---- voice messages (plan 7.1, 7.2) ----

  /**
   * 7.1: a voice note becomes text before it is routed, so it answers a question, revises a plan or reaches a thread
   * like typed text, but never as a yes/no or an option (the router takes those only from typed text). The user sees
   * what was understood as a silent reply to the note, or why there is no text. The note is loaded once: delivery
   * moves the file into the thread's folder (saveMedia). Updates wait meanwhile, so their order stays.
   */
  async function hearVoice(msg, chatId) {
    const media = msg.voice
    const s = notifierSettings()
    const api = engine.api
    if (!s.voiceIn || !api || !engine.outbox) return
    if (Number(media.file_size) > DOWNLOAD_LIMIT_BYTES) return
    const typing = () => {
      api.call('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {})
    }
    typing()
    const timer = setInterval(typing, 4_500)
    timer.unref?.()
    try {
      let file = path.join(inboxDir, 'voice', mediaFileName({ ...media, type: 'voice' }, msg.message_id, now()))
      try {
        const r = await api.getFileAndDownload(media.file_id, { toFile: file })
        file = r.path ?? file
      } catch (error) {
        // Delivery loads it again and reports as before.
        log.warn(`voice: could not load the voice message: ${error?.message ?? error}`)
        return
      }
      media.void_path = file
      const heard = await voice().transcribe(file, { lang: s.lang })
      media.void_handled = true
      if (heard.ok) msg.void_transcript = heard.text
      // What was understood only when asked for (voiceEcho); why there is no text, always.
      const answer = !heard.ok
        ? notice({ lang: lang(), key: VOICE_FAILURE_KEYS[heard.reason] ?? 'm.voiceFailed', icon: '🎙' })
        : s.voiceEcho ? voiceEcho({ lang: lang(), text: heard.text }) : null
      if (answer) {
        const params = { text: answer.text, parse_mode: 'HTML', disable_notification: true, reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true } }
        safe(() => engine.outbox.enqueue({ chatId, kind: 'echo', payload: { method: 'sendMessage', params } }))
      }
      event(heard.ok ? 'voice.heard' : 'voice.not_heard', heard.ok ? { seconds: Math.round(heard.seconds) } : { reason: heard.reason })
    } catch (error) {
      log.warn(`voice: ${error?.message ?? error}`)
    } finally {
      clearInterval(timer)
    }
  }

  /**
   * 7.2: an answer as a voice message, after its text card (kind info sends after done). The voice is made first (a
   * second or two), then queued silently as a reply to the user's message; a failure costs only the voice.
   */
  async function speakAnswer({ threadId, runId, text, replyTo = null, notBefore = null, lang: l }) {
    const o = owner()
    if (!o || !engine.outbox) return
    let made
    try {
      made = await voice().speak(text, { lang: l ?? lang() })
    } catch (error) {
      made = { ok: false, reason: error?.message ?? 'failed' }
    }
    if (!made.ok) {
      event('voice.not_spoken', { thread: threadId, reason: made.reason })
      return
    }
    const params = { disable_notification: true }
    if (replyTo) params.reply_parameters = { message_id: replyTo, allow_sending_without_reply: true }
    safe(() => engine.outbox.enqueue({
      chatId: o.chat_id,
      kind: 'info',
      threadId,
      dedupeKey: `voice:${threadId}:${runId}`,
      notBefore: notBefore ? notBefore + SECOND : null,
      payload: { method: 'sendVoice', params, file: { field: 'voice', path: made.file, filename: made.filename, contentType: made.mime } },
      record: { kind: 'info' },
    }))
    event('voice.spoken', { thread: threadId, seconds: made.seconds == null ? null : Math.round(made.seconds) })
  }

  // ---- media in (Phase 1: saved, the thread gets the path) ----

  async function saveMedia(content, { threadId }) {
    const api = engine.api
    if (!api) return []
    const link = threadId ? safe(() => store.getThreadLink(threadId)) : null
    const dir = path.join(inboxDir, link?.handle ?? 'unsorted')
    const out = []
    for (const media of content?.media ?? []) {
      if (Number(media.file_size) > DOWNLOAD_LIMIT_BYTES) {
        out.push({ type: media.type, error: 'too_big' })
        continue
      }
      try {
        const file = path.join(dir, mediaFileName(media, content.messageId, now()))
        // A voice note hearVoice() already loaded moves into the thread's folder instead of loading again.
        if (media.local_path && safe(() => fs.statSync(media.local_path).isFile(), false)) {
          fs.mkdirSync(dir, { recursive: true })
          try {
            fs.renameSync(media.local_path, file)
          } catch {
            fs.copyFileSync(media.local_path, file)
          }
          out.push({ type: media.type, path: file, duration: media.duration })
          continue
        }
        const r = await api.getFileAndDownload(media.file_id, { toFile: file })
        out.push({ type: media.type, path: r.path ?? file, duration: media.duration })
      } catch (error) {
        out.push({ type: media.type, error: isFileTooBig(error) ? 'too_big' : 'failed' })
        log.warn(`could not save a ${media.type}: ${error?.message ?? error}`)
      }
    }
    return out
  }

  function sweepInbox() {
    const limit = now() - T.inboxRetentionMs
    let dirs = []
    try {
      dirs = fs.readdirSync(inboxDir, { withFileTypes: true })
    } catch {
      return
    }
    for (const d of dirs) {
      if (!d.isDirectory()) continue
      const dir = path.join(inboxDir, d.name)
      for (const name of safe(() => fs.readdirSync(dir), []) ?? []) {
        const file = path.join(dir, name)
        try {
          // Not rmSync: in Node 24.13 it silently leaves files whose path has an umlaut.
          if (fs.statSync(file).mtimeMs < limit) fs.unlinkSync(file)
        } catch {}
      }
    }
  }

  function scheduleCleanup() {
    if (cleanupTimer) return
    const run = () => {
      safe(() => store?.cleanup())
      sweepInbox()
      safe(() => voice().sweep())
    }
    run()
    cleanupTimer = setInterval(run, T.cleanupEveryMs)
    cleanupTimer.unref?.()
  }

  // ---- the bot's profile ----

  async function setShortDescription(active, { timeoutMs = 8_000 } = {}) {
    const api = engine.api
    if (!api) return false
    const text = active
      ? t(lang(), 'bot.shortActive', { pc: pcName.slice(0, 60) })
      : t(lang(), 'bot.shortInactive', { time: new Date(now()).toLocaleTimeString(lang() === 'en' ? 'en-GB' : 'de-DE', { hour: '2-digit', minute: '2-digit', timeZone: notifierSettings().timeZone }) })
    try {
      await api.call('setMyShortDescription', { short_description: text.slice(0, 120) }, { timeoutMs })
      return true
    } catch (error) {
      log.info(`setMyShortDescription: ${error?.message ?? error}`)
      return false
    }
  }

  /**
   * Commands (de, en and the default in the bot's language), descriptions, the name "Void Code · <PC>" (F5) and
   * the settings of a flat Phase-1 bot: not in groups, callback queries with the message. Topics stay as they are
   * (Phase 2). Each step on its own: one refused step never stops the others, and the result says which failed.
   */
  async function setupBot() {
    if (!canPoll()) return { ok: false, error: 'test_copy', steps: {} }
    const api = secret?.botToken ? apiFor(secret.botToken) : null
    if (!api) return { ok: false, error: 'no_token' }
    const l = lang()
    const steps = {}
    const step = async (name, fn) => {
      try {
        await fn()
        steps[name] = 'ok'
      } catch (error) {
        steps[name] = error instanceof TelegramError ? `failed:${error.kind}` : 'failed'
        log.warn(`bot setup ${name}: ${error?.message ?? error}`)
      }
    }
    await step('commands', async () => {
      await api.call('setMyCommands', { commands: commandMenu('de'), language_code: 'de' })
      await api.call('setMyCommands', { commands: commandMenu('en'), language_code: 'en' })
      await api.call('setMyCommands', { commands: commandMenu(l) })
    })
    await step('description', async () => {
      await api.call('setMyDescription', { description: t('de', 'bot.description'), language_code: 'de' })
      await api.call('setMyDescription', { description: t('en', 'bot.description'), language_code: 'en' })
      await api.call('setMyDescription', { description: t(l, 'bot.description') })
    })
    await step('shortDescription', () => api.call('setMyShortDescription', { short_description: t(l, 'bot.shortActive', { pc: pcName.slice(0, 60) }).slice(0, 120) }))
    await step('name', async () => {
      const wanted = botDisplayName(pcName)
      // setMyName has a tight rate limit; only change it when it differs.
      const current = await api.call('getMyName', {})
      if (current?.name !== wanted) await api.call('setMyName', { name: wanted })
    })
    await step('settings', () => api.call('setMySettings', { can_join_groups: false, callback_query_mode: 'default' }))
    let verifiedMe = null
    await step('verify', async () => {
      verifiedMe = await api.call('getMe', {})
      if (verifiedMe?.can_join_groups === true) throw new Error('the bot can still be added to groups')
    })
    lastBotSetup = { at: now(), steps, ok: Object.values(steps).every(s => s === 'ok') }
    safe(() => store?.setBot({ settings_checked_at: now(), pc_name: pcName }))
    safe(() => store?.kvSet(KV_BOT_SETUP, lastBotSetup))
    event('bot.setup', steps)
    return lastBotSetup
  }

  // ---- token ----

  /**
   * Checks a token with getMe (and whether a webhook is set) and stores it only when it works.
   * The token never comes back; the answer names the bot and the masked token.
   */
  async function acceptToken(raw, { chatId = null } = {}) {
    const token = typeof raw === 'string' ? findToken(raw) : null
    if (!token) return [400, { ok: false, error: 'no_token' }]
    if (!supported) return [409, { ok: false, error: 'unsupported_platform' }]
    if (!canPoll()) return [409, { ok: false, error: 'test_copy' }]
    // Without a keyring nothing can be stored, so Telegram is not even asked. A locked one asks the user when it stores.
    if (inKeyring && (await secrets.status()) === 'no_keyring') return [409, { ok: false, error: 'no_keyring' }]
    const api = createApi({ token, baseUrl, fetch: deps.fetch ?? globalThis.fetch, log })
    let me
    try {
      me = await api.call('getMe', {}, { timeoutMs: 10_000 })
    } catch (error) {
      const kind = error instanceof TelegramError ? error.kind : 'network'
      return [kind === 'unauthorized' ? 400 : 502, { ok: false, error: kind === 'unauthorized' ? 'invalid' : 'unreachable' }]
    }
    if (!me?.is_bot || !Number.isSafeInteger(me.id)) return [400, { ok: false, error: 'invalid' }]
    let webhook = null
    try {
      const info = await api.call('getWebhookInfo', {}, { timeoutMs: 10_000 })
      if (info?.url) webhook = { host: safe(() => new URL(info.url).host) ?? 'set' }
    } catch {}
    // Another Void Code marks a bot it polls with "aktiv auf <PC>" (setupBot, setShortDescription). Seeing another
    // PC's mark here is the one cheap, side-effect-free hint that two PCs would fight over this bot; the wizard
    // advises a bot of its own. The mark can be stale (that PC was set up once and is long gone), so it only warns.
    let usedBy = null
    try {
      const short = await api.call('getMyShortDescription', {}, { timeoutMs: 10_000 })
      const pc = activeOnPc(short?.short_description)
      if (pc && pc.toLowerCase() !== pcName.slice(0, 60).trim().toLowerCase()) usedBy = { pc }
    } catch {}
    // No getUpdates probe for "someone else polls this bot": Telegram ends the OLDER request with 409, so a probe
    // would only knock the other program out for a moment and see nothing, and an offset would drop updates. The
    // poller sees a real conflict (409 again and again) and the panel shows it as connection state 'conflict'.
    const installSecret = secret?.installSecret ?? crypto.randomBytes(32).toString('hex')
    try {
      await secrets.save({ botToken: token, installSecret }, { stored: hasBot() })
    } catch (error) {
      const code = String(error?.code ?? 'failed')
      if (inKeyring && (code === 'no_keyring' || code === 'locked')) return [409, { ok: false, error: code === 'locked' ? 'keyring_locked' : code }]
      return [500, { ok: false, error: 'secret_store', code }]
    }
    ensureStore()
    // The old token's poller goes first, through the reconcile chain so nothing restarts it in between: a long poll
    // still running would otherwise store the old bot's updates as the new bot's and move the offset past the new
    // bot's first updates (the user's pairing /start). The poller also refuses such a batch itself (bot check in
    // the same synchronous stretch as the save).
    let changed = false
    let switchError = null
    reconciling = reconciling.then(async () => {
      try {
        if (engine.poller && engine.apiToken !== token) await stopPolling()
        secret = { botToken: token, installSecret }
        secretsError = null
        changed = store.switchBot({ bot_id: me.id, username: me.username ?? null, pc_name: pcName }).changed
      } catch (error) {
        // Never left rejected: every later reconcile() chains onto this promise.
        switchError = error
      }
    })
    await reconciling
    if (switchError) {
      log.error(`switching to bot ${me.id} failed: ${switchError?.stack ?? switchError}`)
      return [500, { ok: false, error: 'store' }]
    }
    // A different bot has never talked to the owner: pairing starts over.
    if (changed) safe(() => ensurePairing().unpair())
    safe(() => ensurePairing().cancel())
    verified = { at: now(), ok: true, bot: { id: me.id, username: me.username ?? null, name: me.first_name ?? null }, error: null }
    touchSetup()
    event('token.saved', { bot: me.id, changed, webhook: !!webhook })
    await reconcile()
    return [200, {
      ok: true,
      token: `${me.id}:••••`,
      bot: { id: me.id, username: me.username ?? null, name: me.first_name ?? null },
      webhook,
      usedBy,
      chatId,
    }]
  }

  /** getMe for the extension page's checks, at most every few minutes. */
  async function verifyToken({ force = false } = {}) {
    await loadSecrets()
    if (!secret?.botToken) return verified = { at: now(), ok: null, bot: null, error: 'missing' }
    if (!canPoll()) return verified = { at: now(), ok: null, bot: verified.bot, error: 'test_copy' }
    if (!force && verified.at && now() - verified.at < T.verifyFreshMs && verified.ok !== null) return verified
    try {
      const me = await apiFor(secret.botToken).call('getMe', {}, { timeoutMs: 8_000 })
      verified = { at: now(), ok: true, bot: { id: me.id, username: me.username ?? null, name: me.first_name ?? null }, error: null }
    } catch (error) {
      const unauthorized = error instanceof TelegramError && error.kind === 'unauthorized'
      verified = { at: now(), ok: unauthorized ? false : verified.ok, bot: verified.bot, error: unauthorized ? 'unauthorized' : 'unreachable' }
    }
    return verified
  }

  async function importFile(file) {
    if (typeof file !== 'string' || !file.trim() || !path.isAbsolute(file)) return [400, { ok: false, error: 'path' }]
    const result = await readCredentialsFile(file)
    if (!result.ok) return [400, { ok: false, error: result.reason }]
    const [status, body] = await acceptToken(result.token, { chatId: result.chatId })
    if (status !== 200) return [status, body]
    body.notes = result.notes
    body.format = result.format
    if (result.chatId == null) return [200, { ...body, takeover: null }]
    // The file knew the chat: ask there "Void Code möchte diesen Bot übernehmen" [Ja, das bin ich] [Nein].
    const p = ensurePairing()
    const { token: importToken, expiresAt } = p.beginImport({ chatId: result.chatId })
    await waitAdopted()
    const card = takeoverAsk({ lang: lang(), cardId: importToken })
    try {
      await engine.api.call('sendMessage', { chat_id: result.chatId, text: card.text, parse_mode: 'HTML', reply_markup: card.reply_markup }, { timeoutMs: 10_000 })
      event('pairing.import_asked')
      return [200, { ...body, takeover: { sent: true, expiresAt } }]
    } catch (error) {
      // Chat gone or the bot blocked there: the panel falls back to the QR pairing.
      p.cancel()
      return [200, { ...body, takeover: { sent: false, error: error instanceof TelegramError ? error.kind : 'failed' } }]
    }
  }

  /** The pairing link is shown only after the poller adopted the bot (K16 drops older updates, not the user's /start). */
  async function waitAdopted() {
    await reconcile()
    const until = now() + T.adoptWaitMs
    while (now() < until) {
      const ps = safe(() => store.getPollState())
      if (ps?.offset > 0 || !engine.poller) return
      await sleep(50)
    }
  }

  // ---- presence (from presence.cjs) ----

  async function onPresence(body) {
    const n = engine.notifier
    if (n) safe(() => n.reportPresence(body))
    const ev = typeof body?.event === 'string' ? body.event : null
    if (!ev) presenceByWindow = body?.byWindow === true
    // A quit that did not happen (the window vetoed it): reports keep coming, so the PC is back.
    if (!ev && engine.offlineSent && now() - engine.offlineAt > 10 * SECOND) comeBack()
    if (ev === 'suspend') await goOffline('suspend')
    else if (ev === 'quit' || ev === 'session-end') await goOffline('quit')
    else if (ev === 'resume') comeBack()
    return { ok: true, keepAwake: keepAwakeNow() }
  }

  /**
   * PC asleep, Void Code closing, or the extension switched off: one silent line, the overview set to "Offline
   * seit …" and the bot's profile saying it, all within the time presence.cjs gives (about 2 s).
   */
  async function goOffline(reason, budgetMs = T.offlineBudgetMs) {
    const o = owner()
    const outbox = engine.outbox
    if (!o || !outbox || engine.offlineSent) return false
    engine.offlineSent = true
    engine.offlineAt = now()
    // Results still waiting for their numbers go now, as they are; nobody would send them later.
    safe(() => engine.notifier?.flush())
    safe(() => store.kvSet(KV_OFFLINE, { at: now(), reason }))
    const card = offlineLine({ lang: lang(), reason })
    safe(() => outbox.enqueue({ chatId: o.chat_id, kind: 'info', priority: PRIORITY.callback, payload: card, dedupeKey: 'offline-line' }))
    const overview = safe(() => store.latestSent(o.chat_id, { kinds: ['overview'] }))
    if (overview?.message_id) {
      const msg = overviewCard({ lang: lang(), offlineSince: now(), timeZone: notifierSettings().timeZone })
      safe(() => outbox.editCard(o.chat_id, overview.message_id, msg, { kind: 'overview', priority: PRIORITY.callback }))
    }
    const description = setShortDescription(false, { timeoutMs: budgetMs })
    await Promise.race([Promise.allSettled([outbox.whenIdle(), description]), sleep(budgetMs, clock)])
    event('offline', { reason })
    return true
  }

  function comeBack() {
    if (!engine.poller) return
    engine.offlineSent = false
    engine.poller.kick('resume')
    engine.outbox?.kick()
    if (engine.notifying && safe(() => store.kvGet(KV_OFFLINE, null))) {
      void setShortDescription(true)
      engine.offlinePending = true
      scheduleBackAgain()
    }
  }

  /** presence.cjs holds powerSaveBlocker('prevent-app-suspension') while this is true. */
  function keepAwakeNow() {
    if (!engine.notifying || !keepAwakeWanted()) return false
    if (safe(() => engine.notifier.presence().state) !== 'away') return false
    // A finished run waiting in the notifier's batch still has to reach the outbox before the PC may sleep.
    if (safe(() => engine.notifier.pending?.()) === true) return true
    const threads = safe(() => engine.watcher.threads(), []) ?? []
    return threads.some(th => th?.live === true || ['preparing', 'queued', 'starting', 'running'].includes(th?.status))
  }

  // ---- the panel's view ----

  function connectionState() {
    if (!supported) return { state: 'unsupported' }
    if (role === 'standby') return { state: 'standby' }
    if (role === 'off') return { state: 'off', reason: 'ports' }
    if (!canPoll()) return { state: 'test_copy' }
    if (secretsError && SECRET_FINAL.has(secretsError)) return { state: 'secret_error', reason: secretsError }
    if (inKeyring && secretsError === 'no_keyring') return { state: 'no_keyring' }
    if (inKeyring && secretsError === 'locked') return { state: 'keyring_locked' }
    // A passing failure (timeout at a busy logon) is not "enter the token again": it is tried again shortly.
    if (secretsError) return { state: 'connecting', reason: `secret_${secretsError}` }
    if (!secret?.botToken) return { state: 'not_set_up' }
    if (!owner()) {
      // A conflict while pairing means the user's "Start" never reaches this PC: the wizard has to say so instead
      // of counting down a code that cannot arrive.
      if (engine.poller && engine.pollerState?.state === 'conflict') {
        const ps = safe(() => store.getPollState(), {}) ?? {}
        return { state: 'conflict', since: ps.conflict_since ?? engine.pollerState.since, reason: engine.pollerState.reason }
      }
      return { state: engine.poller ? 'pairing' : 'not_paired' }
    }
    if (!enabled() && !engine.poller) return { state: 'off' }
    if (safe(() => store.kvGet(KV_BLOCKED, null))) return { state: 'blocked' }
    const ps = safe(() => store.getPollState(), {}) ?? {}
    const p = engine.pollerState
    switch (p.state) {
      case 'polling':
        return { state: 'connected', lastContactAt: ps.last_roundtrip_at ?? null }
      case 'disturbed':
        return { state: 'offline', since: ps.outage_since ?? p.since, reason: p.reason }
      case 'conflict':
        return { state: 'conflict', since: ps.conflict_since ?? p.since, reason: p.reason }
      case 'unauthorized':
        return { state: 'unauthorized' }
      case 'bot_mismatch':
        return { state: 'bot_mismatch' }
      default:
        return { state: 'connecting' }
    }
  }

  function pairingView() {
    const s = safe(() => ensurePairing().status(), null)
    if (!s) return null
    const shown = safe(() => pairing.current(), null)
    const session = s.session
      ? {
          kind: s.session.kind,
          state: s.session.state,
          expiresAt: s.session.expiresAt,
          candidate: s.session.candidate ? { fromId: s.session.candidate.userId, name: s.session.candidate.name ?? null, username: s.session.candidate.username ?? null, via: s.session.candidate.via ?? null } : null,
          ...(shown && s.session.kind !== 'import' ? linksFor(shown) : {}),
        }
      : null
    return {
      session,
      foreign: (s.foreign ?? []).map(f => ({ fromId: f.fromId, failures: f.failures, lastAt: f.lastAt, lockedUntil: f.lockedUntil })),
      pausedUntil: s.pausedUntil ?? null,
    }
  }

  function linksFor(shown) {
    const username = botRow()?.username
    if (!username || !shown?.nonce) return {}
    const links = safe(() => deepLinks(username, shown.nonce), null)
    return links ? { deepLink: links.https, tgLink: links.tg, code: shown.codeDisplay, botUsername: username } : {}
  }

  function stateView() {
    const o = owner()
    const bot = botRow()
    const s = notifierSettings()
    return {
      ok: true,
      platform,
      role,
      polling: canPoll(),
      enabled: enabled(),
      configured: !!secret?.botToken,
      token: masked(),
      // Only an error that needs the user (the token cannot be decrypted here); a passing one is tried again.
      secretsError: secretsError && SECRET_FINAL.has(secretsError) ? secretsError : null,
      bot: bot?.bot_id ? { id: bot.bot_id, username: bot.username ?? null, name: verified.bot?.name ?? null } : null,
      connection: connectionState(),
      owner: o ? { name: o.name ?? null, username: o.username ?? null, pairedAt: o.paired_at ?? null, via: o.paired_via ?? null } : null,
      pairing: pairingView(),
      t3: engine.t3 ? { state: engine.t3.state } : { state: 'off' },
      openRequests: safe(() => store.listOpenRequests({ states: ['open'] }).length, 0),
      presence: safe(() => engine.notifier?.presence() ?? null),
      // This desktop does not say how long nobody used it, so presence.cjs goes by its own window.
      presenceByWindow,
      quietNow: safe(() => engine.notifier?.quietNow() ?? false, false),
      locked: !!safe(() => store?.kvGet(KV.locked, null)),
      settings: { ...s, keepAwake: keepAwakeWanted(), alwaysAsk: config.alwaysAsk === true, lang: config.lang ?? null, uiLang: config.uiLang ?? null },
      pcName,
      botName: botDisplayName(pcName),
      botSetup: lastBotSetup ?? safe(() => store?.kvGet(KV_BOT_SETUP, null)),
      // The tab view: whether Telegram has tabs on for the bot (null: not known yet), and whether they work now.
      topics: { enabled: bot?.topics_enabled ?? null, active: safe(() => engine.topics?.active() ?? false, false) },
      wizard: wizardRequest,
      strangers: safe(() => store.strangerPairFailures({ since: now() - DAY, exceptFromId: o?.user_id }), []),
    }
  }

  function diagnostics() {
    const ps = safe(() => store.getPollState(), null)
    const counts = {}
    for (const st of ['queued', 'sending', 'sent', 'failed', 'unclear', 'cancelled']) counts[st] = safe(() => store.countOutbox(st), null)
    return {
      ok: true,
      role,
      pollingAllowed: canPoll(),
      baseUrl: safe(() => new URL(baseUrl).origin, null),
      poll: ps ? { state: ps.state, offset: ps.offset, conflictSince: ps.conflict_since, outageSince: ps.outage_since, floodUntil: ps.flood_until, lastRoundtripAt: ps.last_roundtrip_at, poller: ps.poller_info } : null,
      poller: safe(() => engine.poller?.status() ?? null),
      outbox: { counts, status: safe(() => engine.outbox?.status() ?? null) },
      t3: safe(() => engine.t3?.status() ?? null),
      // Counts only (no titles): whether the watcher saw T3's threads and how many have a handle for the picker.
      threads: safe(() => ({ synced: engine.watcher?.synced ?? false, known: engine.watcher?.threads().length ?? 0, linked: store.listThreadLinks().length, watcher: engine.watcher?.stats?.() ?? null })),
      routing: safe(() => store.routeStats({ since: now() - 7 * DAY }), null),
      events: safe(() => store.listEvents({ limit: 50 }), []),
      log: [...log.lines],
    }
  }

  // ---- HTTP ----

  async function panelRoute(method, pathname, body) {
    const [, , , ...rest] = pathname.split('/') // '', 'v1', 'telegram', ...
    const route = rest.join('/')
    if (method === 'GET') {
      if (route === 'state') {
        // Somebody looks at the page: a keyring that came or was unlocked meanwhile shows with the next answer.
        if (keyringWaits() && now() >= secretsRetryAt) void lookAgain()
        return [200, stateView()]
      }
      if (route === 'pairing/status') return [200, { ok: true, ...(pairingView() ?? {}), owner: stateView().owner }]
      if (route === 'diagnostics') return [200, diagnostics()]
      return [404, { ok: false, error: 'not-found' }]
    }
    if (method !== 'POST') return [405, { ok: false, error: 'method' }]
    if (role !== 'active') return [409, { ok: false, error: role === 'standby' ? 'standby' : 'not_ready' }]
    // A test copy (VOID_PORT_BASE without a fake Bot API on this machine) never touches a real bot: no getMe, no
    // renaming, no webhook removal, nothing sent, even when someone feeds it the user's token.
    if (BOT_ROUTES.has(route) && !canPoll()) return [409, { ok: false, error: 'test_copy' }]
    await loadSecrets({ force: route === 'retry', again: route === 'retry' })
    ensureStore()
    switch (route) {
      case 'token':
        touchSetup()
        return acceptToken(body?.token)
      case 'import-file':
        touchSetup()
        return importFile(body?.path)
      case 'pairing/start': {
        if (!secret?.botToken || !botRow()?.username) return [409, { ok: false, error: 'no_token' }]
        if (!canPoll()) return [409, { ok: false, error: 'test_copy' }]
        touchSetup()
        // The poller first: the K16 adoption drops what waits now, so it must be done before the link is shown.
        await waitAdopted()
        const issued = ensurePairing().issue()
        const links = deepLinks(botRow().username, issued.nonce)
        event('pairing.start')
        return [200, { ok: true, deepLink: links.https, tgLink: links.tg, code: issued.codeDisplay, expiresAt: issued.expiresAt, botUsername: botRow().username }]
      }
      case 'pairing/confirm': {
        const p = ensurePairing()
        const candidate = p.status().session?.candidate
        const fromId = Number(body?.fromId ?? candidate?.userId)
        const r = p.confirm({ fromId })
        if (!r.ok) return [409, { ok: false, error: r.reason }]
        afterPaired(r.owner, r.previousOwner)
        return [200, { ok: true, owner: { name: r.owner.name, username: r.owner.username, pairedAt: r.owner.pairedAt, via: r.owner.pairedVia } }]
      }
      case 'pairing/cancel':
        ensurePairing().cancel()
        return [200, { ok: true }]
      case 'unpair': {
        const previous = ensurePairing().unpair()
        event('pairing.unpaired')
        await reconcile()
        return [200, { ok: true, unpaired: !!previous }]
      }
      case 'test-message': {
        const o = owner()
        if (!o) return [409, { ok: false, error: 'not_paired' }]
        if (!engine.outbox) return [409, { ok: false, error: 'not_polling' }]
        const text = escapeHtml(SERVICE_TEXTS[lang()].test)
        const r = engine.outbox.enqueue({ chatId: o.chat_id, kind: 'info', payload: { text, parse_mode: 'HTML', disable_notification: false } })
        return [200, { ok: true, queued: r?.ids?.length ?? 1 }]
      }
      case 'settings': {
        const v = validateSettings(body)
        if (v.error) return [400, { ok: false, error: v.error, key: v.key ?? null }]
        const next = { ...config, ...v.settings }
        if (v.settings.quiet) next.quiet = { ...(config.quiet ?? {}), ...v.settings.quiet }
        if (next.lang === null) delete next.lang
        if (next.uiLang === null) delete next.uiLang
        if (next.timeZone === null) delete next.timeZone
        const modeBefore = config.mode
        const viewBefore = config.view ?? 'flat'
        writeConfig(next)
        // The tab view: Telegram's tab mode follows the choice, and the pinned line is not needed in it.
        if (v.settings.view !== undefined && v.settings.view !== viewBefore) {
          const tabs = v.settings.view === 'topic'
          if (tabs) safe(() => engine.pinbar?.retire(owner()?.chat_id))
          else safe(() => engine.pinbar?.poke())
          engine.topics?.applyMode(tabs).catch(() => {})
        }
        event('settings', { keys: Object.keys(v.settings) })
        // A held question must not wait for the user to leave once the mode no longer asks for that.
        if (v.settings.mode !== undefined && v.settings.mode !== modeBefore) safe(() => engine.notifier?.settingsChanged?.())
        return [200, { ok: true, settings: stateView().settings }]
      }
      case 'setup-bot':
        if (!secret?.botToken) return [409, { ok: false, error: 'no_token' }]
        return [200, { ok: true, ...(await setupBot()) }]
      case 'voice/status':
        // What works on this PC for voice messages: T3's speech recognition, the Windows voices, T3's voice models.
        return [200, { ok: true, ...(await voice().status()) }]
      case 'topics/cleanup': {
        // "Aufräumen" in the tab view: the tabs of archived and deleted threads go (with their messages).
        if (!engine.topics || !engine.api) return [409, { ok: false, error: 'not_polling' }]
        return [200, { ok: true, deleted: await engine.topics.cleanup() }]
      }
      case 'lock': {
        // Locking works from the panel and from /sperren; unlocking only here, at the PC (plan 8.5).
        if (typeof body?.locked !== 'boolean') return [400, { ok: false, error: 'body' }]
        if (body.locked) store.kvSet(KV.locked, { at: now(), by: 'pc' })
        else store.kvDelete(KV.locked)
        return [200, { ok: true, locked: body.locked }]
      }
      case 'webhook/delete': {
        if (!secret?.botToken) return [409, { ok: false, error: 'no_token' }]
        try {
          await apiFor(secret.botToken).call('deleteWebhook', { drop_pending_updates: false })
        } catch (error) {
          return [502, { ok: false, error: error instanceof TelegramError ? error.kind : 'failed' }]
        }
        engine.poller?.kick('webhook deleted')
        return [200, { ok: true }]
      }
      case 'retry':
        verified.at = 0
        engine.poller?.kick('retry')
        engine.outbox?.resume()
        engine.outbox?.kick()
        await reconcile()
        return [200, { ok: true }]
      default:
        return [404, { ok: false, error: 'not-found' }]
    }
  }

  function listen(port) {
    let wanted = port
    if (wanted === undefined) {
      try {
        wanted = deps.port ?? servicePort('telegram', env)
      } catch (error) {
        // An unusable VOID_PORT_BASE stops the service instead of falling back to the user's real block.
        role = 'off'
        log.warn(`not started: ${error?.message ?? error}`)
        return Promise.resolve(role)
      }
    }
    return new Promise(resolve => {
      // This runs inside T3's server: a request must never leave a rejected promise behind (Node 24 ends the
      // process on an unhandled rejection).
      const srv = http.createServer((req, res) => {
        serve(req, res).catch(error => {
          log.error(`request failed: ${error?.stack ?? error}`)
          try {
            if (!res.headersSent) res.writeHead(500)
            res.end()
          } catch {}
        })
      })
      srv.once('listening', () => {
        server = srv
        becomeActive()
        resolve(role)
      })
      srv.once('error', error => {
        srv.close()
        if (role !== 'active') {
          role = error?.code === 'EADDRINUSE' ? 'standby' : 'off'
          if (role === 'standby') scheduleStandbyRetry(wanted)
          log.info(role === 'standby' ? 'another Void Code on this PC polls Telegram; standing by' : `cannot listen: ${error?.message ?? error}`)
        }
        resolve(role)
      })
      srv.listen(wanted, '127.0.0.1')
      srv.unref()
    })
  }

  function scheduleStandbyRetry(port) {
    if (stopped || standbyTimer) return
    standbyTimer = setTimeout(() => {
      standbyTimer = null
      if (!stopped && role === 'standby') void listen(port)
    }, T.standbyRetryMs)
    standbyTimer.unref?.()
  }

  function becomeActive() {
    role = 'active'
    // Only the winner writes the presence token: a standby instance must not lock presence.cjs out of the active one.
    presenceToken = crypto.randomBytes(24).toString('hex')
    try {
      fs.mkdirSync(dataDir, { recursive: true })
      fs.writeFileSync(tokenFile, presenceToken, { mode: 0o600 })
    } catch (error) {
      log.warn(`cannot write the presence token: ${error?.message ?? error}`)
    }
    // Everything slow happens after start() returned: DPAPI takes up to a second, the store opens a file.
    void (async () => {
      await loadSecrets()
      try {
        ensureStore()
        ensurePairing()
      } catch (error) {
        log.error(`cannot open the state: ${error?.message ?? error}`)
        return
      }
      await reconcile()
    })()
  }

  async function serve(req, res) {
    const send = (status, payload, headers = {}) => {
      if (res.headersSent) return
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers })
      res.end(JSON.stringify(payload))
    }
    if (!loopbackHost(req.headers.host)) return void res.writeHead(403).end()
    // Node's HTTP parser accepts absolute-form targets that WHATWG URL refuses ("GET http://[/"): a plain 400, never
    // a rejection that could end T3's server process.
    let url
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1')
    } catch {
      return void res.writeHead(400).end()
    }
    const origin = req.headers.origin
    if (url.pathname === '/v1/telegram/presence') {
      // Only presence.cjs: a local program with the token of this start, never a web page.
      if (origin) return void res.writeHead(403).end()
      if (!tokenMatches(req.headers['x-void-token'])) return send(401, { ok: false, error: 'token' })
      if (req.method !== 'POST') return send(405, { ok: false, error: 'method' })
      const body = await readBody(req)
      if (body === undefined) return send(400, { ok: false, error: 'body' })
      try {
        return send(200, await onPresence(body ?? {}))
      } catch (error) {
        log.error(`presence failed: ${error?.stack ?? error}`)
        return send(500, { ok: false })
      }
    }
    if (!url.pathname.startsWith('/v1/telegram/')) return send(404, { ok: false, error: 'not-found' })
    // The panel: Void Code's own window only (no Origin, or its own); any other web page is refused.
    if (origin && !windowOrigin(origin, env)) return void res.writeHead(403).end()
    const cors = {
      'Access-Control-Allow-Origin': origin ?? 't3code://app',
      'Access-Control-Allow-Private-Network': 'true',
      Vary: 'Origin',
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...cors, 'Cache-Control': 'no-store', 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type' })
      return void res.end()
    }
    const body = req.method === 'POST' ? await readBody(req) : null
    if (body === undefined) return send(400, { ok: false, error: 'body' }, cors)
    try {
      const [status, payload] = await panelRoute(req.method ?? 'GET', url.pathname, body)
      send(status, payload, cors)
    } catch (error) {
      log.error(`${req.method} ${url.pathname} failed: ${error?.stack ?? error}`)
      send(500, { ok: false, error: 'internal' }, cors)
    }
  }

  function tokenMatches(given) {
    if (!presenceToken || typeof given !== 'string') return false
    const a = Buffer.from(given)
    const b = Buffer.from(presenceToken)
    return a.length === b.length && crypto.timingSafeEqual(a, b)
  }

  /** JSON body (also sent as text/plain); undefined when it is not JSON or too large. */
  function readBody(req) {
    return new Promise(resolve => {
      let raw = ''
      let tooBig = false
      req.setEncoding('utf8')
      req.on('data', chunk => {
        if (tooBig) return
        raw += chunk
        if (raw.length > MAX_BODY) {
          tooBig = true
          resolve(undefined)
          req.destroy()
        }
      })
      req.on('end', () => {
        if (tooBig) return
        if (!raw.trim()) return resolve(null)
        try {
          resolve(JSON.parse(raw))
        } catch {
          resolve(undefined)
        }
      })
      req.on('error', () => resolve(undefined))
    })
  }

  // ---- public ----

  const api = {
    /** Listens and returns at once; DPAPI, the store and the T3 connection follow in the background. */
    start() {
      if (!supported) {
        role = 'off'
        return Promise.resolve(role)
      }
      return listen()
    },
    listen,

    /** The extension's switch changed. Off: one silent line in the chat, the profile says so, polling stops. */
    async setEnabled(on) {
      if (role !== 'active') return
      if (on) {
        if (engine.notifying) return
        // Switched on: now a locked keyring may ask.
        if (keyringWaits()) await loadSecrets({ force: true })
        await reconcile()
        return
      }
      setupUntil = 0
      if (setupTimer) clock.clearTimeout(setupTimer)
      setupTimer = null
      await reconciling
      if (engine.outbox && owner()) {
        await goOffline('disabled', T.disableBudgetMs)
      }
      await reconcile()
    },

    /** Settings → Connections → Telegram Remote: "Einrichten" opens the wizard in the panel (it polls GET state and sees this). */
    requestWizard(kind = 'setup') {
      wizardRequest = { kind, at: now() }
      touchSetup()
      void reconcile()
      return wizardRequest
    },

    /** For the host's checks. Waits for the stored token on the first call. */
    async checkState() {
      await loadSecrets()
      if (role === 'active') ensureStore()
      const v = secret?.botToken && role === 'active' ? await verifyToken() : verified
      return { ...stateView(), verified: { ok: v.ok, error: v.error, at: v.at } }
    },

    onOptionChange(id, value) {
      if (id === 'keepAwake') writeConfig({ ...config, keepAwake: value })
      if (id === 'quietHours') writeConfig({ ...config, quiet: { ...(config.quiet ?? {}), enabled: value } })
    },

    state: () => stateView(),
    diagnostics,
    setupBot,
    reconcile,

    /** Stops everything (tests, shutdown). The store is closed; the service cannot be started again. */
    stop() {
      stopping ??= stopAll()
      return stopping
    },
  }

  let stopping = null
  async function stopAll() {
    stopped = true
    if (standbyTimer) clearTimeout(standbyTimer)
    if (setupTimer) clock.clearTimeout(setupTimer)
    if (secretsTimer) clock.clearTimeout(secretsTimer)
    if (cleanupTimer) clearInterval(cleanupTimer)
    await reconciling
    stopNotifying()
    await stopT3()
    await stopPolling()
    await intake.catch(() => {})
    await engine.responder?.stop()
    engine.responder = null
    if (server) await new Promise(resolve => server.close(() => resolve()))
    server = null
    safe(() => store?.close())
    store = null
  }

  return {
    ...api,
    get role() {
      return role
    },
    get port() {
      return server?.address()?.port ?? null
    },
    get presenceToken() {
      return presenceToken
    },
    /** Test access to the parts; never exposed over HTTP. */
    get _engine() {
      return engine
    },
    get _store() {
      return store
    },
    /** Waits until every stored update was handled (tests). */
    idle: async () => {
      await intake
      await engine.responder?.idle()
    },
  }
}
