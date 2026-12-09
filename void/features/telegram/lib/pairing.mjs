// Pairing: who is the one Telegram user this Void Code answers to.
//
// Three ways in, all started from the Void Code window, never from the chat (access never changes from Telegram):
//   link    The panel shows a QR / link `t.me/<bot>?start=p_<nonce>`. Tapping "Starten" sends `/start p_<nonce>`.
//           128-bit nonce, 10 min, single use. A wrong code never locks this path.
//   code    Some Telegram clients drop the start payload when the chat already exists, so the panel also shows an
//           8-character code (KQ7M-4PXH). The user sends it to the bot. Wrong guesses count per `from.id`
//           (5 in 10 min locks that sender for 1 h), so a stranger who knows the bot cannot lock the owner out;
//           across all senders there is only a rate limit (30 in 10 min, then 1 min pause).
//   import  A file from another program brought a chat_id. The bot asks in that chat "is this you?" and the tap
//           from exactly that user in exactly that private chat binds the owner. Choosing the file on the PC is the
//           PC-side half of the confirmation, so no second click in the window is needed.
// link and code end in a candidate that the window must confirm ("<Name> (@user) – bist du das? [Ja, koppeln]"),
// so a leaked QR screenshot cannot pair a stranger silently.
//
// Only hashes of the nonce, the code and the import token are stored (HMAC with an install secret when given).
// The plain values live in this process only, so the panel can show the same QR again after a reload.
// Nothing here talks to Telegram: callers turn the returned outcome into texts (lib/texts.mjs) and sends.
import crypto from 'node:crypto'

export const PAIRING_TTL_MS = 10 * 60_000
/** How long the window has to confirm a candidate, counted from the moment Telegram delivered it. */
export const CONFIRM_TTL_MS = 10 * 60_000
/** The plan: when nobody taps "Ja, das bin ich" within 3 min, the window falls back to the QR. */
export const IMPORT_TTL_MS = 3 * 60_000
/** Same alphabet as thread handles: no 0/O, 1/I/L, so a code read off the screen cannot be mistyped into another. */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const CODE_LENGTH = 8
export const NONCE_PREFIX = 'p_'
export const LIMITS = Object.freeze({
  perSender: Object.freeze({ failures: 5, windowMs: 10 * 60_000, lockMs: 60 * 60_000 }),
  global: Object.freeze({ attempts: 30, windowMs: 10 * 60_000, pauseMs: 60_000 }),
})
/** Attempts older than this can no longer influence a lock (window + lock), so they are pruned. */
const ATTEMPT_HORIZON_MS = LIMITS.perSender.windowMs + LIMITS.perSender.lockMs

const NONCE_RE = /^p_[A-Za-z0-9_-]{22}$/
const IMPORT_TOKEN_RE = /^i[A-Za-z0-9_-]{12}$/
const DIGIT = /[2-9]/
const LETTER = /[A-Z]/
const DEFAULT_PEPPER = 'void-code/telegram/pairing/v1'

/**
 * @typedef {{ id: number, is_bot?: boolean, first_name?: string, last_name?: string, username?: string, language_code?: string }} TgUser
 * @typedef {{ id: number, type: string }} TgChat
 * @typedef {'link'|'code'|'import'} PairedVia
 * @typedef {{ userId: number, chatId: number, name: string, username: string|null, pairedAt: number, pairedVia: PairedVia }} Owner
 *   Same columns as the store's `owner` table (user_id, chat_id, name, username, paired_at, paired_via).
 * @typedef {{ userId: number, chatId: number, name: string, username: string|null, languageCode: string|null,
 *   via: 'link'|'code', claimedAt: number, confirmBy: number }} Candidate
 * @typedef {{ v: 1, kind: 'link'|'import', nonceHash: string, codeHash: string|null, createdAt: number,
 *   expiresAt: number, usedAt: number|null, candidate: Candidate|null, importChatId: number|null }} PairingSession
 *   For kind 'import' nonceHash is the hash of the callback token. Never holds a plain nonce, code or token.
 * @typedef {{ fromId: number, at: number, ok: boolean }} Attempt   Same columns as `pair_attempts`.
 *
 * @typedef {object} PairingRepo  Synchronous persistence (node:sqlite is synchronous). The service adapts the store
 *   to this; createMemoryPairingRepo() is the reference implementation.
 * @property {() => PairingSession|null} loadSession
 * @property {(session: PairingSession|null) => void} saveSession
 * @property {(attempt: Attempt) => void} addAttempt
 * @property {(sinceMs: number) => Attempt[]} attemptsSince   attempts with at >= sinceMs, any order
 * @property {(beforeMs: number) => void} pruneAttempts       delete attempts with at < beforeMs
 * @property {() => Owner|null} getOwner
 * @property {(owner: Owner|null) => void} setOwner
 * @property {(<T>(fn: () => T) => T)=} tx                      optional: run fn atomically (store.tx)
 *
 * @typedef {{ bytes(n: number): Buffer, int(max: number): number }} RandomSource
 */

// ---------------------------------------------------------------------------------------------------------------
// Pure helpers (exported for the router, the panel and tests)

/** `KQ7M4PXH` → `KQ7M-4PXH`: two groups of four read and type more easily than eight in a row. */
export function formatCode(code) {
  return `${code.slice(0, 4)}-${code.slice(4)}`
}

/**
 * What the user typed, as a code, or null when it does not look like one. Spaces, hyphens and dashes anywhere are
 * dropped and case is ignored (phones capitalise the first letter). A code always has a digit and a letter, so
 * ordinary eight-letter words ("STRENGTH") are never mistaken for a guess and never count as a failed attempt.
 * @param {string} text
 */
export function normalizeCode(text) {
  if (typeof text !== 'string' || text.length > 40) return null
  const raw = text.replace(/[\s\-‐-―−_.]/g, '').toUpperCase()
  if (raw.length !== CODE_LENGTH) return null
  for (const ch of raw) if (!CODE_ALPHABET.includes(ch)) return null
  return DIGIT.test(raw) && LETTER.test(raw) ? raw : null
}

/**
 * `/start`, `/start@bot`, with or without one payload word. Returns null for anything else, including
 * `/starting` and a start with several words (Telegram puts exactly one parameter there).
 * @param {string} text
 * @returns {{ payload: string|null } | null}
 */
export function parseStart(text) {
  if (typeof text !== 'string') return null
  const m = /^\/start(?:@[A-Za-z0-9_]{1,64})?(?:\s+(\S+))?\s*$/i.exec(text.trim())
  return m ? { payload: m[1] ?? null } : null
}

export const isNonce = value => typeof value === 'string' && NONCE_RE.test(value)
export const isImportToken = value => typeof value === 'string' && IMPORT_TOKEN_RE.test(value)

/**
 * Links for the QR and the "In Telegram öffnen" button. Bot usernames are 5–32 chars of [A-Za-z0-9_], starting with
 * a letter; anything else would make a link that opens the wrong chat or none, so it throws.
 * @param {string} botUsername  with or without a leading @
 * @param {string} nonce        `p_…`
 */
export function deepLinks(botUsername, nonce) {
  const bot = String(botUsername ?? '').replace(/^@/, '')
  if (!/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(bot)) throw new Error('deepLinks: not a bot username')
  if (!isNonce(nonce)) throw new Error('deepLinks: not a pairing nonce')
  return { https: `https://t.me/${bot}?start=${nonce}`, tg: `tg://resolve?domain=${bot}&start=${nonce}` }
}

/**
 * The gate every update and every button tap passes: the owner, in the owner's private chat. In a private chat
 * chat.id equals from.id; checking both keeps a group the owner is in from ever counting.
 * @param {Owner|null} owner @param {TgUser|undefined} from @param {TgChat|undefined} chat
 */
export function isOwnerChat(owner, from, chat) {
  return !!owner && !!from && !!chat && chat.type === 'private' && from.is_bot !== true &&
    from.id === owner.userId && chat.id === owner.chatId
}

/** "Max Muster", falling back to the username or the id so the confirm line never shows an empty name. */
export function displayName(from) {
  const name = [from?.first_name, from?.last_name].filter(s => typeof s === 'string' && s.trim()).join(' ').trim()
  return (name || from?.username || String(from?.id ?? '')).slice(0, 128)
}

/**
 * Until when a sender is locked: any 5 failures within 10 min lock for 1 h from the fifth. Computed from the
 * attempts alone (the `pair_attempts` table has no lock column), so a restart keeps the lock.
 * @param {Attempt[]} attempts  of one sender, any order @param {number} now
 * @returns {number|null}
 */
export function senderLockedUntil(attempts, now, limits = LIMITS.perSender) {
  const failures = attempts.filter(a => !a.ok).map(a => a.at).sort((a, b) => a - b)
  let until = null
  for (let i = limits.failures - 1; i < failures.length; i++) {
    if (failures[i] - failures[i - limits.failures + 1] <= limits.windowMs) {
      const end = failures[i] + limits.lockMs
      if (until === null || end > until) until = end
    }
  }
  return until !== null && until > now ? until : null
}

/**
 * The guard against a crowd of senders: with 30 evaluated attempts in the last 10 min, nobody is evaluated for
 * 1 min after the latest. Attempts made during the pause are not recorded, so it ends on its own.
 * @param {Attempt[]} attempts  of everyone @param {number} now
 * @returns {number|null}
 */
export function globalPausedUntil(attempts, now, limits = LIMITS.global) {
  const recent = attempts.filter(a => a.at > now - limits.windowMs && a.at <= now)
  if (recent.length < limits.attempts) return null
  const last = Math.max(...recent.map(a => a.at))
  const until = last + limits.pauseMs
  return until > now ? until : null
}

// ---------------------------------------------------------------------------------------------------------------
// Reference repo

/** In-memory PairingRepo for tests and as the shape the store adapter must have. */
export function createMemoryPairingRepo() {
  let session = null
  let owner = null
  let attempts = []
  const clone = v => (v == null ? null : structuredClone(v))
  return {
    loadSession: () => clone(session),
    saveSession: s => { session = clone(s) },
    addAttempt: a => { attempts.push({ fromId: a.fromId, at: a.at, ok: !!a.ok }) },
    attemptsSince: since => attempts.filter(a => a.at >= since).map(a => ({ ...a })),
    pruneAttempts: before => { attempts = attempts.filter(a => a.at >= before) },
    getOwner: () => clone(owner),
    setOwner: o => { owner = clone(o) },
    tx: fn => fn(),
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The pairing service

/** @type {RandomSource} */
const cryptoRandom = { bytes: n => crypto.randomBytes(n), int: max => crypto.randomInt(max) }

/**
 * @param {object} deps
 * @param {PairingRepo} deps.repo
 * @param {{ now(): number }} [deps.clock]
 * @param {RandomSource} [deps.random]
 * @param {string|Buffer} [deps.pepper]  the install secret from secret.dpapi; makes stored hashes useless without it
 * @param {((line: string) => void) | { info?(line: string): void }} [deps.log]
 */
export function createPairing({ repo, clock = { now: Date.now }, random = cryptoRandom, pepper = DEFAULT_PEPPER, log } = {}) {
  if (!repo) throw new Error('createPairing: repo is required')
  const key = Buffer.isBuffer(pepper) ? Buffer.from(pepper) : Buffer.from(String(pepper), 'utf8')
  if (key.length === 0) throw new Error('createPairing: pepper must not be empty')
  const say = typeof log === 'function' ? log : typeof log?.info === 'function' ? log.info.bind(log) : () => {}
  const atomically = fn => (typeof repo.tx === 'function' ? repo.tx(fn) : fn())
  const now = () => clock.now()

  // Domain-separated so a nonce can never match as a code or an import token and the other way round.
  const hash = (label, value) => crypto.createHmac('sha256', key).update(`${label}\0${value}`).digest('hex')
  const sameHash = (a, b) =>
    typeof a === 'string' && typeof b === 'string' && a.length === b.length &&
    crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))

  /** Plain values of the current link session, this process only. Keyed by the nonce hash so a stale cache never shows. */
  let shown = null

  function newCode() {
    // Rejection keeps the "digit and letter" rule that normalizeCode relies on; about 1 in 10 draws is redrawn.
    for (;;) {
      let code = ''
      for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[random.int(CODE_ALPHABET.length)]
      if (DIGIT.test(code) && LETTER.test(code)) return code
    }
  }

  const activeSession = (s, t) => !!s && t < s.expiresAt && !s.usedAt
  const sessionState = (s, t) => {
    if (!s) return null
    if (s.candidate) return t <= s.candidate.confirmBy ? 'confirming' : 'expired'
    if (s.usedAt) return 'expired'
    return t < s.expiresAt ? 'waiting' : 'expired'
  }

  function recordAttempt(fromId, ok, t) {
    atomically(() => {
      repo.addAttempt({ fromId, at: t, ok })
      repo.pruneAttempts(t - ATTEMPT_HORIZON_MS)
    })
  }

  function claim(session, from, via, t) {
    /** @type {Candidate} */
    const candidate = {
      userId: from.id,
      chatId: from.id,
      name: displayName(from),
      username: typeof from.username === 'string' && from.username ? from.username : null,
      languageCode: typeof from.language_code === 'string' ? from.language_code : null,
      via,
      claimedAt: t,
      confirmBy: t + CONFIRM_TTL_MS,
    }
    // Single use: once claimed, neither the nonce nor the code is accepted again, so a second sender can never
    // replace the candidate the window is about to confirm.
    repo.saveSession({ ...session, usedAt: t, candidate })
    shown = null
    say(`telegram pairing: candidate via ${via}`)
    return { kind: 'claimed', handled: true, via, candidate: { ...candidate } }
  }

  function senderProblem(from, chat) {
    if (!from || !Number.isSafeInteger(from.id) || from.id <= 0) return 'no_sender'
    if (from.is_bot === true) return 'bot'
    if (!chat || chat.type !== 'private' || chat.id !== from.id) return 'not_private'
    return null
  }

  return {
    /**
     * Opens a new link/code window (wizard step 2, "Neu koppeln"). Replaces any earlier window, so an old QR or an
     * open import question stops working. The current owner stays until a new pairing is confirmed.
     * @returns {{ nonce: string, code: string, codeDisplay: string, expiresAt: number }}
     */
    issue() {
      const t = now()
      const nonce = NONCE_PREFIX + random.bytes(16).toString('base64url')
      const code = newCode()
      /** @type {PairingSession} */
      const session = {
        v: 1, kind: 'link', nonceHash: hash('nonce', nonce), codeHash: hash('code', code),
        createdAt: t, expiresAt: t + PAIRING_TTL_MS, usedAt: null, candidate: null, importChatId: null,
      }
      repo.saveSession(session)
      shown = { nonceHash: session.nonceHash, nonce, code }
      say('telegram pairing: link and code issued')
      return { nonce, code, codeDisplay: formatCode(code), expiresAt: session.expiresAt }
    },

    /** The open link window's plain values for the panel, or null (none, expired, claimed, or made before a restart). */
    current() {
      const s = repo.loadSession()
      if (!shown || !s || s.kind !== 'link' || !activeSession(s, now()) || s.nonceHash !== shown.nonceHash) return null
      return { nonce: shown.nonce, code: shown.code, codeDisplay: formatCode(shown.code), expiresAt: s.expiresAt }
    },

    /**
     * Import with a known chat: the caller sends "✦ Void Code möchte diesen Bot übernehmen … [Ja] [Nein]" to chatId
     * with the token in the buttons' callback_data. Replaces any open window.
     * @param {{ chatId: number }} args  positive: only a private chat (chat.id == user id) can be the owner's
     * @returns {{ token: string, expiresAt: number }}
     */
    beginImport({ chatId } = {}) {
      if (!Number.isSafeInteger(chatId) || chatId <= 0) throw new Error('beginImport: chatId must be a positive integer')
      const t = now()
      const token = 'i' + random.bytes(9).toString('base64url')
      repo.saveSession({
        v: 1, kind: 'import', nonceHash: hash('import', token), codeHash: null,
        createdAt: t, expiresAt: t + IMPORT_TTL_MS, usedAt: null, candidate: null, importChatId: chatId,
      })
      shown = null
      say('telegram pairing: import confirmation opened')
      return { token, expiresAt: t + IMPORT_TTL_MS }
    },

    /**
     * Looks at one text message. `handled: false` means "not about pairing, route it as usual" (owner → router,
     * anyone else → stranger handling). Call it for every message from a non-owner, and for the owner's too
     * while status().session is open (re-pairing with the same account). Never downloads or sends anything.
     * Outcomes: claimed · need_code (bare /start, payload lost) · link_invalid · wrong_code · locked ·
     * rate_limited · rejected (group chat, bot) · no_window · not_pairing.
     * @param {{ from?: TgUser, chat?: TgChat, text?: string }} message
     */
    handleMessage({ from, chat, text } = {}) {
      if (typeof text !== 'string') return { kind: 'not_pairing', handled: false }
      const start = parseStart(text)
      /** @type {'nonce'|'bare_start'|'code'|null} */
      let intent = null
      let code = null
      if (start && start.payload && start.payload.startsWith(NONCE_PREFIX)) intent = 'nonce'
      else if (start && !start.payload) intent = 'bare_start'
      else if ((code = normalizeCode(start ? start.payload : text))) intent = 'code'
      // `/start t_…` (focus links) and every other text belong to the router.
      if (!intent) return { kind: 'not_pairing', handled: false }

      const t = now()
      const s = repo.loadSession()
      const linkOpen = !!s && s.kind === 'link' && activeSession(s, t)

      if (intent === 'bare_start') {
        // A bare /start is also the owner's normal "hello"; it is only ours while a code is waiting.
        if (!linkOpen) return { kind: 'no_window', handled: false }
        const problem = senderProblem(from, chat)
        if (problem) return { kind: 'rejected', handled: true, reason: problem }
        return { kind: 'need_code', handled: true, expiresAt: s.expiresAt }
      }

      const problem = senderProblem(from, chat)
      if (problem) return { kind: 'rejected', handled: true, reason: problem }

      if (intent === 'nonce') {
        // A 128-bit nonce cannot be guessed, so failures here are not counted and never lock anyone. Expired,
        // used, replaced and made-up links all get the same answer: make a new one in Void Code.
        if (!linkOpen || !isNonce(start.payload) || !sameHash(hash('nonce', start.payload), s.nonceHash)) {
          say('telegram pairing: link not valid (expired, used or unknown)')
          return { kind: 'link_invalid', handled: true }
        }
        return atomically(() => claim(s, from, 'link', t))
      }

      // intent === 'code'
      if (!linkOpen) return { kind: 'no_window', handled: false }
      const all = repo.attemptsSince(t - ATTEMPT_HORIZON_MS)
      const pausedUntil = globalPausedUntil(all, t)
      if (pausedUntil) return { kind: 'rate_limited', handled: true, until: pausedUntil }
      const mine = all.filter(a => a.fromId === from.id)
      const lockedUntil = senderLockedUntil(mine, t)
      if (lockedUntil) return { kind: 'locked', handled: true, until: lockedUntil, justLocked: false }

      const ok = sameHash(hash('code', code), s.codeHash)
      recordAttempt(from.id, ok, t)
      if (ok) return atomically(() => claim(s, from, 'code', t))

      const after = [...mine, { fromId: from.id, at: t, ok: false }]
      const nowLocked = senderLockedUntil(after, t)
      say('telegram pairing: wrong code')
      if (nowLocked) return { kind: 'locked', handled: true, until: nowLocked, justLocked: true }
      const windowFailures = after.filter(a => !a.ok && a.at > t - LIMITS.perSender.windowMs).length
      return { kind: 'wrong_code', handled: true, remaining: Math.max(0, LIMITS.perSender.failures - windowFailures) }
    },

    /**
     * A tap on the import question. Only the expected user in the expected private chat counts; anyone else gets
     * `ignored` and must get no answer at all (the caller still answers the callback query to stop the spinner).
     * @param {{ from?: TgUser, chat?: TgChat, token?: string, choice?: 'yes'|'no' }} tap
     */
    handleImportAnswer({ from, chat, token, choice } = {}) {
      const t = now()
      const s = repo.loadSession()
      if (!s || s.kind !== 'import' || !isImportToken(token) || !sameHash(hash('import', token), s.nonceHash)) {
        return { kind: 'ignored', reason: 'unknown' }
      }
      if (senderProblem(from, chat) || from.id !== s.importChatId || chat.id !== s.importChatId) {
        say('telegram pairing: import tap from someone else ignored')
        return { kind: 'ignored', reason: 'wrong_sender' }
      }
      if (t >= s.expiresAt) return { kind: 'expired' }
      if (choice === 'no') {
        repo.saveSession(null)
        say('telegram pairing: import declined in chat')
        return { kind: 'declined' }
      }
      if (choice !== 'yes') return { kind: 'ignored', reason: 'choice' }
      return atomically(() => {
        const previousOwner = repo.getOwner()
        /** @type {Owner} */
        const owner = {
          userId: from.id, chatId: chat.id, name: displayName(from),
          username: typeof from.username === 'string' && from.username ? from.username : null,
          pairedAt: t, pairedVia: 'import',
        }
        repo.setOwner(owner)
        repo.saveSession(null)
        say('telegram pairing: paired via import')
        return { kind: 'paired', owner: { ...owner }, previousOwner }
      })
    },

    /**
     * "Ja, koppeln" in the window. Pass the fromId the window showed: if the candidate is not that user any more
     * (a new window was opened meanwhile), nothing is bound.
     * @param {{ fromId?: number }} [args]
     * @returns {{ ok: true, owner: Owner, previousOwner: Owner|null } | { ok: false, reason: 'no_candidate'|'stale'|'expired' }}
     */
    confirm({ fromId } = {}) {
      const t = now()
      return atomically(() => {
        const s = repo.loadSession()
        if (!s?.candidate) return { ok: false, reason: 'no_candidate' }
        if (fromId !== undefined && fromId !== s.candidate.userId) return { ok: false, reason: 'stale' }
        if (t > s.candidate.confirmBy) {
          repo.saveSession(null)
          return { ok: false, reason: 'expired' }
        }
        const c = s.candidate
        const previousOwner = repo.getOwner()
        /** @type {Owner} */
        const owner = { userId: c.userId, chatId: c.chatId, name: c.name, username: c.username, pairedAt: t, pairedVia: c.via }
        repo.setOwner(owner)
        repo.saveSession(null)
        say(`telegram pairing: paired via ${c.via}`)
        return { ok: true, owner: { ...owner }, previousOwner }
      })
    },

    /** "Nein, das bin ich nicht": the link may have leaked, so the whole window closes; the panel issues a new one. */
    decline() {
      const s = repo.loadSession()
      if (s) say('telegram pairing: candidate declined')
      repo.saveSession(null)
      shown = null
    },

    /** The wizard was closed: no window stays open behind the user's back. */
    cancel() {
      repo.saveSession(null)
      shown = null
    },

    /** "Entkoppeln": nobody is owner afterwards and every update counts as a stranger's. */
    unpair() {
      return atomically(() => {
        const previous = repo.getOwner()
        repo.setOwner(null)
        repo.saveSession(null)
        shown = null
        if (previous) say('telegram pairing: unpaired')
        return previous
      })
    },

    owner: () => repo.getOwner(),
    /** @param {TgUser|undefined} from @param {TgChat|undefined} chat */
    isOwner: (from, chat) => isOwnerChat(repo.getOwner(), from, chat),

    /**
     * For the panel: the open window (never its plain values; use current()), the owner, failed code attempts by
     * other senders ("2 fremde Versuche – ignoriert") and the global pause.
     */
    status() {
      const t = now()
      const s = repo.loadSession()
      const owner = repo.getOwner()
      const all = repo.attemptsSince(t - ATTEMPT_HORIZON_MS)
      const bySender = new Map()
      for (const a of all) {
        if (a.ok || (owner && a.fromId === owner.userId) || (s?.candidate && a.fromId === s.candidate.userId)) continue
        const list = bySender.get(a.fromId) ?? []
        list.push(a)
        bySender.set(a.fromId, list)
      }
      const foreign = [...bySender].map(([fromId, list]) => ({
        fromId,
        failures: list.length,
        lastAt: Math.max(...list.map(a => a.at)),
        lockedUntil: senderLockedUntil(list, t),
      })).sort((a, b) => b.lastAt - a.lastAt)
      return {
        session: s ? {
          kind: s.kind,
          state: sessionState(s, t),
          expiresAt: s.candidate ? s.candidate.confirmBy : s.expiresAt,
          candidate: s.candidate ? { ...s.candidate } : null,
        } : null,
        owner,
        foreign,
        pausedUntil: globalPausedUntil(all, t),
      }
    },
  }
}
