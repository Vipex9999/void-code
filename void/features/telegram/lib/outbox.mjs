// Telegram send queue: every bot message, edit, delete and callback answer goes through here.
//
// Why a persistent queue and not direct api.call: Telegram allows about one message per second per chat and answers
// more with 429 + retry_after; a card must survive a restart between "decided to send" and "sent"; and a send whose
// fate is unknown must never be repeated, because a duplicate approval card is worse than a missing one (the
// request can be re-carded, a duplicate cannot be taken back). The rows live in the store's outbox table.
//
// Rules (plan 6.5 "Sendetakt und Prioritäten", Hermes adapter.py):
// - Order: answerCallbackQuery > cards and final states > receipts > done > info (store.PRIORITY), then oldest first.
// - Pacing: at least `minGapMs` (1 s) between two calls into the same chat. Callback answers are not chat messages
//   and are never paced, nor do they wait behind a running upload: they have their own small lane, because the
//   user's button spins until they arrive.
// - 429: the row waits retry_after; the whole bot waits with it (one owner chat, and Telegram's flood limits are
//   per bot as much as per chat). A window longer than 5 s is written to poll_state.flood_until, so a restart
//   inside the window does not hammer Telegram again (plan 6.5 "429 > 5 s -> Sperrfenster speichern").
// - Unknown outcome: a send that may have reached Telegram (botapi kind 'unclear', or a row found in 'sending'
//   after a crash) becomes 'unclear' and is never sent again.
// - Certainly-not-sent failures (network before connect, timeouts of side-effect-free methods) are retried after
//   1, 2, 5, 10, 30 s; meanwhile the whole main lane waits, so an outage costs one request per step, not one per row.
// - Edits: a newer edit of the same message replaces a queued older one (only the newest state matters; a final
//   state is never dropped for pacing or flood reasons, only superseded by a newer edit the caller asked for).
//   "message is not modified" counts as success.
// - Each row is ONE Bot API call. A long text (render.layoutLong: up to 4 parts plus a .md file) becomes one row
//   per part with the same priority and a shared part_group, inserted in order. A crash in the middle of a group
//   therefore loses at most the part that was in flight (unclear), never repeats a sent part, and still sends the
//   rest. Rows of higher priority may slip in between two parts; every part carries #K7 and (i/n), so that is fine.
// - Sent messages are recorded in sent_msg (kind, excerpt, topic_id, thread/request, part_group, loud) in the same
//   transaction that marks the row sent, so routing (router level 3) can resolve replies to them.
//
// Payloads stored in outbox.payload_json: { method, params, file?, record?, asked? }. chat_id (and message_thread_id for
// sends into a topic) are added at send time from the row, so a row cannot address a different chat than its
// chat_id column says.
import crypto from 'node:crypto'
import { PRIORITY, SENT_KINDS } from './store.mjs'
import {
  TelegramError, redactToken, mayHaveSideEffect,
  isNotModified, isMessageGone, isReplyTargetGone, isThreadNotFound, isCantParseEntities, isQueryTooOld,
} from './botapi.mjs'
import { htmlToText, excerpt as makeExcerpt } from './render.mjs'

/**
 * What a caller enqueues, how urgent it is, and which sent_msg kind a resulting message is recorded as.
 * `final` is the closing state of a card (edit or send): same urgency as a card.
 */
export const OUTBOX_KINDS = Object.freeze({
  callback: Object.freeze({ priority: PRIORITY.callback, sent: null }),
  card: Object.freeze({ priority: PRIORITY.card, sent: 'card' }),
  final: Object.freeze({ priority: PRIORITY.card, sent: 'card' }),
  picker: Object.freeze({ priority: PRIORITY.card, sent: 'picker' }),
  force_reply: Object.freeze({ priority: PRIORITY.card, sent: 'force_reply' }),
  receipt: Object.freeze({ priority: PRIORITY.receipt, sent: 'receipt' }),
  echo: Object.freeze({ priority: PRIORITY.receipt, sent: 'echo' }),
  done: Object.freeze({ priority: PRIORITY.done, sent: 'card' }),
  info: Object.freeze({ priority: PRIORITY.info, sent: 'info' }),
  overview: Object.freeze({ priority: PRIORITY.info, sent: 'overview' }),
  // A reaction on the user's message instead of a receipt (its fallback is the receipt).
  reaction: Object.freeze({ priority: PRIORITY.receipt, sent: null }),
  // The silent card of a running thread, edited while it runs and deleted when the thread needs the user.
  live: Object.freeze({ priority: PRIORITY.info, sent: 'live' }),
  // The pinned line naming the thread messages go to.
  pin: Object.freeze({ priority: PRIORITY.info, sent: 'pin' }),
})

export const DEFAULT_TIMING = Object.freeze({
  /** Minimum gap between two calls into one chat (Telegram: about 1 message/s per chat). */
  minGapMs: 1_000,
  /** Waits after consecutive network failures of the main lane. */
  backoffMs: Object.freeze([1_000, 2_000, 5_000, 10_000, 30_000]),
  /** 429 windows longer than this are persisted (plan 6.5). */
  persistFloodOverMs: 5_000,
  /** A row older than this is dropped instead of sent (a card from yesterday only confuses). */
  maxAgeMs: 24 * 60 * 60_000,
  /** A callback answer older than this is useless: the button stopped spinning long ago. */
  callbackMaxAgeMs: 10 * 60_000,
  /** Callback answers in flight at once. */
  maxFastInFlight: 4,
  /** Even with nothing due the queue is looked at this often (clock jumps, rows due far in the future). */
  safetyWakeMs: 60_000,
  /** stop() waits this long for calls in flight before cutting them (cut sends become 'unclear'). */
  stopGraceMs: 5_000,
})

// Group parts are keyed <dedupe_key>#<i>; render.layoutLong makes at most MAX_PARTS (4) messages plus one file.
const MAX_GROUP_PARTS = 16
const EXCERPT_MAX = 200
// Methods that take message_thread_id (a send into a topic). Edits and deletes address a message id instead.
const TOPIC_METHOD = /^(send(?!ChatAction$)|copyMessages?$|forwardMessages?$|sendChatAction$)/
const isEditMethod = m => /^edit/.test(m)
const isFastMethod = m => m === 'answerCallbackQuery'

/** @param {any} log */
function makeLog(log) {
  const emit = (level, text) => {
    const line = redactToken(text)
    try {
      if (typeof log === 'function') log(`[telegram] ${level}: outbox: ${line}`)
      else log?.[level]?.(`outbox: ${line}`)
    } catch {
      // a broken logger must not stop sending
    }
  }
  return { debug: t => emit('debug', t), info: t => emit('info', t), warn: t => emit('warn', t), error: t => emit('error', t) }
}

function describeError(err) {
  if (err instanceof TelegramError) return { kind: err.kind, code: err.code, message: redactToken(err.description || err.message).slice(0, 300) }
  return { kind: 'internal', code: null, message: redactToken(err?.message ?? String(err)).slice(0, 300) }
}

/** File for a multipart field, in a form that survives JSON (payload_json). */
function normalizeFile(file) {
  if (!file || typeof file !== 'object') throw new TypeError('outbox: file must be an object')
  const out = { field: file.field ?? 'document' }
  if (file.filename != null) out.filename = String(file.filename)
  if (file.contentType != null) out.contentType = String(file.contentType)
  if (typeof file.path === 'string' && file.path) out.path = file.path
  else if (typeof file.data === 'string') out.data = file.data
  else if (file.data instanceof Uint8Array) out.base64 = Buffer.from(file.data).toString('base64')
  else if (typeof file.base64 === 'string') out.base64 = file.base64
  else throw new TypeError('outbox: file needs path, data (string/bytes) or base64')
  return out
}

/** A render card ({text, parse_mode, ...}), a render Send ({method, params, file?}) or a list of them -> Sends. */
function toSends(payload) {
  const list = Array.isArray(payload) ? payload : [payload]
  return list.map(item => {
    if (!item || typeof item !== 'object') throw new TypeError('outbox: payload must be a card, a send or a list of them')
    if (typeof item.method === 'string') {
      if (!/^[A-Za-z]{1,64}$/.test(item.method)) throw new TypeError(`outbox: invalid method ${JSON.stringify(item.method)}`)
      const send = { method: item.method, params: { ...(item.params ?? {}) } }
      if (item.file) send.file = normalizeFile(item.file)
      if (item.image && typeof item.image === 'object') send.image = { ...item.image }
      if (item.fallback) {
        const [alt] = toSends(item.fallback)
        delete alt.fallback
        send.fallback = { ...alt, ...(item.fallback.record ? { record: { ...item.fallback.record } } : {}) }
      }
      return send
    }
    if (typeof item.text === 'string') return { method: 'sendMessage', params: { ...item } }
    throw new TypeError('outbox: payload item has neither method nor text')
  })
}

/** Default dedupe key: one queued answer per callback query, one queued edit per message and method. */
function autoKey(send, chatId) {
  if (isFastMethod(send.method) && send.params.callback_query_id != null) return `cb:${send.params.callback_query_id}`
  if (isEditMethod(send.method) && send.params.message_id != null) return `edit:${send.method}:${chatId}:${send.params.message_id}`
  return null
}

/**
 * @typedef {{ now(): number, setTimeout: Function, clearTimeout: Function }} Clock
 * @typedef {object} OutboxEntry
 * @property {number} chatId
 * @property {keyof typeof OUTBOX_KINDS} kind
 * @property {object|object[]} payload  card, Send ({method, params, file?}) or Send[] (render.layoutLong)
 * @property {number|null} [topicId]
 * @property {number} [priority]  overrides the kind's priority
 * @property {boolean} [loud]  default: !params.disable_notification for sends, false otherwise
 * @property {string} [dedupeKey]  replaces a still-queued row with the same key
 * @property {string} [threadId]
 * @property {number} [requestId]
 * @property {number} [notBefore]  ms; not sent earlier ("Immer" mode: cards wait 45 s)
 * @property {string} [asked]  what a request card asks for (lib/asked.mjs); kept in the row, not sent
 * @property {{ kind?: string, excerpt?: string, partGroup?: string } | false} [record]  sent_msg recording;
 *   false = do not record. Edits are recorded only when record is given (to refresh kind/excerpt).
 *
 * @typedef {{ reason: 'unclear'|'interrupted'|'expired'|'gone'|'blocked'|'rejected', unclear: boolean, error: object|null }} FailInfo
 *
 * @param {object} deps
 * @param {ReturnType<import('./store.mjs').openStore>} deps.store
 * @param {{ call: Function }} deps.api
 * @param {Clock} [deps.clock]
 * @param {any} [deps.log]
 * @param {Partial<typeof DEFAULT_TIMING>} [deps.timing]
 * @param {boolean} [deps.recover]  at start, turn rows left in 'sending' into 'unclear' (default true; only the
 *   instance that won the service port may run an outbox at all)
 * @param {{ onSent?: (row: object, info: { result: unknown, messageIds: number[], fallback: string|null }) => void,
 *   onFailed?: (row: object, info: FailInfo) => void, onTopicGone?: (row: object) => void,
 *   onSuperseded?: (row: object, info: { reason: 'superseded' }) => void,
 *   onState?: (status: object) => void }} [deps.hooks]
 *   onSuperseded: a row that was to be retried was dropped because a newer row with its dedupe key is queued.
 * @param {(spec: object) => Promise<Uint8Array|null>} [deps.renderImage]  draws a payload's `image` as PNG at send
 *   time; without it (or when it fails) a row with an image goes out as its `fallback`
 * @param {(row: object) => Promise<number|null>} [deps.resolveTopic]  the tab view (E1): the forum topic a message
 *   goes to, asked for just before a send of a row without a topic (null: flat)
 */
export function createOutbox({
  store,
  api,
  clock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: t => clearTimeout(t) },
  log,
  timing = {},
  recover = true,
  hooks = {},
  renderImage = null,
  resolveTopic = null,
}) {
  if (!store || !api || typeof api.call !== 'function') throw new TypeError('createOutbox: store and api are required')
  const T = { ...DEFAULT_TIMING, ...timing }
  const L = makeLog(log)

  let running = false
  /** @type {null|'unauthorized'} */
  let paused = null
  let timer = null
  let pumping = false
  let again = false
  let mainBusy = false
  /**
   * The picture of the row that is next, drawn before its turn to send: an approval that comes meanwhile goes first.
   * png: undefined while it is being drawn, null when there is none.
   * @type {{ id: number, spec: string, png?: Uint8Array|null }|null}
   */
  let drawn = null
  let fastInFlight = 0
  /** @type {Set<AbortController>} */
  const inFlight = new Set()
  /** @type {Set<Promise<void>>} */
  const tasks = new Set()
  /** chat id -> when the last call into it finished */
  const lastCallAt = new Map()
  /** chats seen in this process; used to find another chat's row while one chat is paced */
  const knownChats = new Set()
  let floodUntil = 0
  let floodPersisted = false
  let netGateUntil = 0
  let netFailures = 0
  /** @type {Array<() => void>} */
  let idleWaiters = []

  const now = () => clock.now()

  function hook(name, ...args) {
    try {
      hooks[name]?.(...args)
    } catch (err) {
      L.warn(`${name} hook failed (${err?.message ?? err})`)
    }
  }

  // ---- enqueue ----

  /**
   * Queues one or more calls. Must not be called for a chat that is not the owner's (the caller checks).
   * Safe inside a caller's store.tx: sending starts only after the current synchronous work (and so the caller's
   * transaction) has finished.
   * @param {OutboxEntry} entry
   * @returns {{ ids: number[], group: string|null, deduped: boolean }}
   */
  function enqueue(entry) {
    const def = OUTBOX_KINDS[entry?.kind]
    if (!def) throw new TypeError(`outbox.enqueue: unknown kind ${JSON.stringify(entry?.kind)}`)
    if (!Number.isSafeInteger(entry.chatId)) throw new TypeError('outbox.enqueue: chatId must be an integer')
    if (entry.record && entry.record.kind && !SENT_KINDS.includes(entry.record.kind)) {
      throw new TypeError(`outbox.enqueue: unknown sent kind ${JSON.stringify(entry.record.kind)}`)
    }
    const sends = toSends(entry.payload)
    if (!sends.length) throw new TypeError('outbox.enqueue: nothing to send')
    const multi = sends.length > 1
    if (multi && sends.length > MAX_GROUP_PARTS) throw new TypeError(`outbox.enqueue: at most ${MAX_GROUP_PARTS} parts`)
    const priority = entry.priority ?? def.priority
    if (!Number.isInteger(priority) || priority < 0 || priority > 9) throw new TypeError('outbox.enqueue: priority must be 0..9')
    const group = entry.record?.partGroup ?? (multi ? `g${crypto.randomBytes(6).toString('hex')}` : null)

    const out = store.tx(() => {
      // A new version of a multi-part message replaces all still-queued parts of the old one, whatever their count.
      if (multi && entry.dedupeKey) for (let i = 0; i < MAX_GROUP_PARTS; i++) store.cancelOutbox({ dedupe_key: `${entry.dedupeKey}#${i}` })
      const ids = []
      let deduped = false
      sends.forEach((send, i) => {
        const fast = isFastMethod(send.method)
        const edit = isEditMethod(send.method)
        let recordKind = null
        if (entry.record !== false && !fast) recordKind = entry.record?.kind ?? (edit && !entry.record ? null : def.sent)
        const record = recordKind
          ? { kind: recordKind, part_group: group, part: i + 1, parts: sends.length, ...(entry.record?.excerpt != null ? { excerpt: String(entry.record.excerpt) } : {}) }
          : null
        const sendish = !fast && !edit && send.method !== 'deleteMessage'
        const loud = entry.loud ?? (sendish ? !send.params.disable_notification : false)
        const dedupe = entry.dedupeKey ? (multi ? `${entry.dedupeKey}#${i}` : entry.dedupeKey) : autoKey(send, entry.chatId)
        const r = store.enqueue({
          chat_id: entry.chatId,
          topic_id: entry.topicId ?? null,
          kind: entry.kind,
          payload_json: {
            method: send.method, params: send.params, ...(send.file ? { file: send.file } : {}), record,
            ...(send.image ? { image: send.image } : {}), ...(send.fallback ? { fallback: send.fallback } : {}),
            ...(entry.asked ? { asked: entry.asked } : {}),
          },
          loud,
          priority,
          dedupe_key: dedupe ?? null,
          thread_id: entry.threadId ?? null,
          request_id: entry.requestId ?? null,
          not_before: entry.notBefore ?? null,
        })
        ids.push(r.id)
        deduped ||= r.deduped
      })
      return { ids, group, deduped }
    })
    knownChats.add(entry.chatId)
    // Not now: the caller may still be inside its own transaction, which could roll back.
    queueMicrotask(pump)
    return out
  }

  // ---- the pump ----

  function pump() {
    if (!running) return
    if (pumping) {
      again = true
      return
    }
    pumping = true
    try {
      do {
        again = false
        step()
      } while (again && running)
    } catch (err) {
      // A store failure must not kill the queue; look again a little later.
      L.error(`queue step failed (${err?.message ?? err})`)
      wakeAt(now() + T.backoffMs[0])
    } finally {
      pumping = false
    }
  }

  function wakeAt(at) {
    if (timer) clock.clearTimeout(timer)
    timer = null
    if (at == null || !running) return
    const delay = Math.min(Math.max(0, at - now()), T.safetyWakeMs)
    timer = clock.setTimeout(() => {
      timer = null
      pump()
    }, delay)
  }

  const paceRelease = chatId => (lastCallAt.get(chatId) ?? -Infinity) + T.minGapMs
  const better = (a, b) => a.priority < b.priority || (a.priority === b.priority && a.id < b.id)

  function step() {
    if (paused) return settleIdle(false)
    const t = now()
    let dispatched = false

    // Fast lane: callback answers sort first (priority 0) and go out at once, next to a running main call.
    while (fastInFlight < T.maxFastInFlight) {
      const row = store.nextOutbox({ at: t })
      if (!row || !isFastMethod(row.payload_json?.method)) break
      const claimed = store.claimOutbox(row.id)
      if (!claimed) continue
      fastInFlight++
      dispatched = true
      track(dispatch(claimed, true).finally(() => {
        fastInFlight--
        pump()
      }))
    }

    if (mainBusy) return settleIdle(true)
    if (t < floodUntil) {
      wakeAt(floodUntil)
      return settleIdle(dispatched)
    }
    if (t < netGateUntil) {
      wakeAt(netGateUntil)
      return settleIdle(dispatched)
    }
    let row = store.nextOutbox({ at: t })
    if (!row) {
      wakeAt(store.nextOutboxAt())
      return settleIdle(dispatched)
    }
    if (isFastMethod(row.payload_json?.method)) return settleIdle(true) // fast lane full; a finishing answer re-pumps
    knownChats.add(row.chat_id)
    if (t < paceRelease(row.chat_id)) {
      // This chat must wait; another chat may not.
      let best = null
      let release = paceRelease(row.chat_id)
      for (const chatId of knownChats) {
        if (chatId === row.chat_id) continue
        if (t < paceRelease(chatId)) {
          release = Math.min(release, paceRelease(chatId))
          continue
        }
        const r = store.nextOutbox({ at: t, chatId })
        if (r && !isFastMethod(r.payload_json?.method) && (!best || better(r, best))) best = r
      }
      if (!best) {
        wakeAt(release)
        return settleIdle(dispatched)
      }
      row = best
    }
    if (row.payload_json?.image) {
      const spec = JSON.stringify(row.payload_json.image)
      if (drawn?.id !== row.id || drawn.spec !== spec) {
        const mine = (drawn = { id: row.id, spec, png: undefined })
        void drawImage(row.payload_json.image).then(png => {
          mine.png = png
          if (drawn === mine) pump()
        })
      }
      if (drawn.png === undefined) return settleIdle(true)
    }
    const claimed = store.claimOutbox(row.id)
    if (!claimed) {
      again = true
      return
    }
    const png = claimed.payload_json?.image && drawn?.id === claimed.id ? drawn.png : null
    if (claimed.payload_json?.image) drawn = null
    mainBusy = true
    track(dispatch(claimed, false, png).finally(() => {
      mainBusy = false
      lastCallAt.set(claimed.chat_id, now())
      pump()
    }))
    settleIdle(true)
  }

  function track(promise) {
    tasks.add(promise)
    promise.finally(() => tasks.delete(promise))
  }

  function settleIdle(busy) {
    if (busy || mainBusy || fastInFlight > 0 || !idleWaiters.length) return
    const waiters = idleWaiters
    idleWaiters = []
    for (const w of waiters) w()
  }

  // ---- one call ----

  /**
   * Sends one claimed row and settles it. Never throws.
   * @param {object} row  claimed (state 'sending')
   * @param {boolean} fast
   * @param {Uint8Array|null} [png]  its picture, when it has one
   */
  async function dispatch(claimed, fast, png = null) {
    let row = claimed
    const payload = row.payload_json
    try {
      if (!payload || typeof payload.method !== 'string') {
        store.failOutbox(row.id, { error: 'invalid payload' })
        hook('onFailed', row, { reason: 'rejected', unclear: false, error: { kind: 'internal', code: null, message: 'invalid payload' } })
        return
      }
      const age = now() - (row.created_at ?? now())
      if (age > (fast ? T.callbackMaxAgeMs : T.maxAgeMs)) {
        store.failOutbox(row.id, { error: 'expired before it could be sent' })
        L.info(`dropped ${payload.method} #${row.id}: too old (${Math.round(age / 60_000)} min)`)
        hook('onFailed', row, { reason: 'expired', unclear: false, error: null })
        return
      }
      // The tab view: a thread's first message creates its tab; the rows queued before that learn it here, and an
      // answer to a message in a tab goes into that tab.
      if (row.topic_id == null && typeof resolveTopic === 'function' && TOPIC_METHOD.test(payload.method) && payload.params?.message_thread_id == null) {
        let topic = null
        try {
          topic = await resolveTopic(row)
        } catch {}
        if (Number.isSafeInteger(topic)) row = { ...row, topic_id: topic }
      }
      const prepare = send => {
        const p = { ...send.params }
        if (!fast) p.chat_id = row.chat_id
        if (row.topic_id != null && p.message_thread_id == null && TOPIC_METHOD.test(send.method)) p.message_thread_id = row.topic_id
        return p
      }
      let { method } = payload
      let params = prepare(payload)
      let files = payload.file ? buildFiles(payload.file) : undefined
      let record = payload.record
      const alt = payload.fallback && typeof payload.fallback.method === 'string' ? payload.fallback : null
      const useFallback = why => {
        L.info(`${method} #${row.id}: ${why}; sending ${alt.method} instead`)
        method = alt.method
        params = prepare(alt)
        files = alt.file ? buildFiles(alt.file) : undefined
        record = alt.record ?? record
      }
      if (payload.image) {
        // An image card is drawn only when it is next (step()), so a queued card never holds a picture of an old state.
        if (png) files = { [payload.image.field ?? 'photo']: { data: png, filename: 'karte.png', contentType: 'image/png' } }
        else if (alt) useFallback('no picture')
        else throw new TelegramError({ kind: 'bad_request', method, description: 'image could not be drawn', local: true })
      }
      const ctl = new AbortController()
      inFlight.add(ctl)
      let outcome
      try {
        try {
          outcome = await callWithFallbacks(row, method, params, files, ctl.signal)
        } catch (err) {
          // A form Telegram refused for certain (a reaction the chat does not allow, a picture it cannot take) has
          // a plain alternative: send that rather than nothing. An edit that changes nothing or has no message left
          // needs none.
          if (!alt || method === alt.method || !(err instanceof TelegramError) || err.kind !== 'bad_request' || isNotModified(err) || isMessageGone(err)) throw err
          useFallback(err.description || 'refused')
          outcome = await callWithFallbacks(row, method, params, files, ctl.signal)
        }
      } finally {
        inFlight.delete(ctl)
      }
      settleSent(row, method, outcome.params, outcome.result, outcome.fallback, fast, record)
    } catch (err) {
      settleFailed(row, payload?.method ?? '?', err, fast)
    }
  }

  /** The PNG of an image card, or null: no renderer, a renderer that failed, or one that took too long. */
  async function drawImage(spec) {
    if (typeof renderImage !== 'function') return null
    try {
      const png = await renderImage(spec)
      return png instanceof Uint8Array && png.length ? png : null
    } catch (err) {
      L.warn(`image card could not be drawn (${err?.message ?? err})`)
      return null
    }
  }

  function buildFiles(file) {
    const spec = { ...(file.filename ? { filename: file.filename } : {}), ...(file.contentType ? { contentType: file.contentType } : {}) }
    if (file.path) return { [file.field]: { path: file.path, ...spec } }
    if (file.base64 != null) return { [file.field]: { data: Buffer.from(file.base64, 'base64'), ...spec } }
    return { [file.field]: { data: file.data ?? '', ...spec } }
  }

  /**
   * One call plus the safe retries for 400s that certainly posted nothing: a reply target that is gone (send without
   * the reply), a topic that is gone (send flat, tell the topics module), HTML Telegram cannot parse (a render bug:
   * send the visible text without formatting rather than nothing).
   */
  async function callWithFallbacks(row, method, params, files, signal) {
    let p = params
    let fallback = null
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const result = await api.call(method, p, { signal, files })
        return { result, params: p, fallback }
      } catch (err) {
        if (!(err instanceof TelegramError) || err.kind !== 'bad_request' || err.local) throw err
        const next = fallbackFor(err, method, p)
        if (!next) throw err
        L.warn(`${method} #${row.id}: ${next.note} (${err.description})`)
        if (next.note === 'flat') hook('onTopicGone', row)
        p = next.params
        fallback = fallback ? `${fallback}+${next.note}` : next.note
      }
    }
    throw new TelegramError({ kind: 'bad_request', method, description: 'gave up after fallbacks' })
  }

  function fallbackFor(err, method, p) {
    if (isReplyTargetGone(err)) {
      if (p.reply_parameters && !p.reply_parameters.allow_sending_without_reply) {
        return { note: 'no_reply', params: { ...p, reply_parameters: { ...p.reply_parameters, allow_sending_without_reply: true } } }
      }
      if (p.reply_to_message_id != null && !p.allow_sending_without_reply) return { note: 'no_reply', params: { ...p, allow_sending_without_reply: true } }
      return null
    }
    if (isThreadNotFound(err) && p.message_thread_id != null && TOPIC_METHOD.test(method)) {
      const { message_thread_id, ...rest } = p
      return { note: 'flat', params: rest }
    }
    if (isCantParseEntities(err) && p.parse_mode) {
      const { parse_mode, entities, caption_entities, ...rest } = p
      if (typeof rest.text === 'string') rest.text = htmlToText(rest.text)
      if (typeof rest.caption === 'string') rest.caption = htmlToText(rest.caption)
      return { note: 'plain', params: rest }
    }
    return null
  }

  // ---- settling ----

  function settleSent(row, method, params, result, fallback, fast, sentRecord = undefined) {
    const messages = Array.isArray(result)
      ? result.filter(m => Number.isSafeInteger(m?.message_id))
      : Number.isSafeInteger(result?.message_id) ? [result] : []
    const mids = messages.map(m => m.message_id)
    if (!mids.length && isEditMethod(method) && Number.isSafeInteger(params.message_id)) mids.push(params.message_id)
    const record = sentRecord === undefined ? row.payload_json?.record : sentRecord
    const write = () => {
      if (record && messages.length) {
        for (const m of messages) {
          const text = m.text ?? m.caption ?? htmlToText(params.text ?? params.caption ?? '')
          store.recordSent({
            chat_id: row.chat_id,
            message_id: m.message_id,
            thread_id: row.thread_id ?? null,
            request_id: row.request_id ?? null,
            kind: record.kind,
            topic_id: Number.isSafeInteger(m.message_thread_id) ? m.message_thread_id : fallback?.includes('flat') ? null : row.topic_id ?? null,
            part_group: record.part_group ?? null,
            excerpt: record.excerpt ?? makeExcerpt(text, EXCERPT_MAX),
            loud: Boolean(row.loud),
          })
        }
      }
      if (method === 'deleteMessage' && Number.isSafeInteger(params.message_id)) store.deleteSent(row.chat_id, params.message_id)
      store.completeOutbox(row.id, mids.length ? mids : null)
    }
    try {
      store.tx(write)
    } catch (err) {
      // The message is out; failing to remember it must not make it look unsent.
      L.error(`sent #${row.id} but could not record it (${err?.message ?? err})`)
      try {
        store.completeOutbox(row.id, mids.length ? mids : null)
      } catch {}
    }
    if (!fast) {
      netFailures = 0
      netGateUntil = 0
      if (floodPersisted && now() >= floodUntil) {
        floodPersisted = false
        persistFlood(null)
      }
    }
    hook('onSent', row, { result, messageIds: mids, fallback })
  }

  function settleFailed(row, method, err, fast) {
    const desc = describeError(err)
    const t = now()
    const tg = err instanceof TelegramError ? err : null
    const fail = (reason, { unclear = false } = {}) => {
      safe(() => store.failOutbox(row.id, { error: `${desc.kind}: ${desc.message}`, unclear }))
      hook('onFailed', row, { reason, unclear, error: desc })
    }
    const retry = (nextAt, why) => {
      const r = safe(() => store.retryOutbox(row.id, { nextAt, error: why }))
      if (r === 'superseded') {
        // A newer row with the same dedupe key was queued while this one was in flight; the store dropped this one
        // and the newer row (newest text) is sent instead. Not a failure: onFailed would make a card's request
        // undeliverable although its replacement is still queued. Whoever waits on the key hears from that row.
        L.debug(`${method} #${row.id} not retried: a newer row with its dedupe key is queued`)
        hook('onSuperseded', row, { reason: 'superseded' })
      }
      return r
    }

    // Outcomes that are success in disguise.
    if (tg && isEditMethod(method) && isNotModified(tg)) return settleSent(row, method, row.payload_json.params, true, null, fast)
    if (tg && fast && isQueryTooOld(tg)) {
      L.debug(`callback answer #${row.id} came too late; the tap itself still counts`)
      safe(() => store.completeOutbox(row.id, null))
      return
    }

    if (!tg) {
      // A bug or a store failure around the call: if the call may have gone out, treat it as unclear.
      L.error(`${method} #${row.id} failed unexpectedly (${desc.message})`)
      return fail(mayHaveSideEffect(method) ? 'unclear' : 'rejected', { unclear: mayHaveSideEffect(method) })
    }
    switch (tg.kind) {
      case 'unclear':
        L.warn(`${method} #${row.id} may or may not have arrived (${desc.message}); it is not sent again`)
        return fail('unclear', { unclear: true })
      case 'flood': {
        const ms = Math.max(1, Number(tg.retryAfter) || 1) * 1000
        retry(t + ms, desc.message)
        if (!fast) {
          floodUntil = Math.max(floodUntil, t + ms)
          if (ms > T.persistFloodOverMs) {
            floodPersisted = true
            persistFlood(floodUntil)
          }
          L.warn(`flood limit: sending paused for ${Math.round(ms / 1000)} s`)
          emitState()
        }
        return
      }
      case 'network':
      case 'timeout': {
        if (tg.aborted && !running) {
          // stop() cut a call that certainly did nothing (no side effect, or never connected): send it next time.
          return retry(t, 'stopped')
        }
        const list = T.backoffMs
        if (fast) return retry(t + list[0], desc.message)
        netFailures++
        netGateUntil = t + list[Math.min(netFailures - 1, list.length - 1)]
        retry(netGateUntil, desc.message)
        if (netFailures === 1) L.warn(`cannot reach Telegram (${desc.message}); retrying`)
        return
      }
      case 'unauthorized':
        // Nothing was sent (Telegram refused the token). Keep the row; sending waits for resume() with a good token.
        retry(t, desc.message)
        if (paused !== 'unauthorized') {
          paused = 'unauthorized'
          L.error('Telegram refused the token; sending paused')
          emitState()
        }
        return
      case 'forbidden':
        L.warn(`${method} #${row.id}: ${desc.message}`)
        return fail('blocked')
      default:
        if (isMessageGone(tg)) {
          if (method === 'deleteMessage' && Number.isSafeInteger(row.payload_json?.params?.message_id)) safe(() => store.deleteSent(row.chat_id, row.payload_json.params.message_id))
          return fail('gone')
        }
        L.warn(`${method} #${row.id} was refused (${desc.message})`)
        return fail('rejected')
    }
  }

  function persistFlood(until) {
    safe(() => store.setPollState({ flood_until: until }))
  }

  function safe(fn) {
    try {
      return fn()
    } catch (err) {
      L.error(`store write failed (${err?.message ?? err})`)
      return null
    }
  }

  function status() {
    const t = now()
    let queued = null
    try {
      queued = store.countOutbox('queued')
    } catch {}
    return {
      running,
      paused,
      floodUntil: floodUntil > t ? floodUntil : null,
      networkRetryAt: netGateUntil > t ? netGateUntil : null,
      queued,
      inFlight: (mainBusy ? 1 : 0) + fastInFlight,
    }
  }

  function emitState() {
    hook('onState', status())
  }

  // ---- public ----

  return {
    /** Starts sending. Rows left in 'sending' by a crash become 'unclear' first (onFailed reason 'interrupted'). */
    start() {
      if (running) return
      running = true
      paused = null
      try {
        const persisted = store.getPollState().flood_until
        if (Number.isFinite(persisted) && persisted > now()) {
          floodUntil = persisted
          floodPersisted = true
        }
      } catch {}
      if (recover) {
        let rows = []
        try {
          rows = store.recoverOutbox()
        } catch (err) {
          L.error(`cannot recover the queue (${err?.message ?? err})`)
        }
        for (const row of rows) {
          L.warn(`${row.payload_json?.method ?? 'call'} #${row.id} was in flight at the last stop; it is not sent again`)
          hook('onFailed', row, { reason: 'interrupted', unclear: true, error: null })
        }
      }
      pump()
    },

    /**
     * Stops sending. Calls in flight get `graceMs` to finish; then they are cut (a cut send becomes 'unclear').
     * @param {{ graceMs?: number }} [opts]
     */
    async stop({ graceMs = T.stopGraceMs } = {}) {
      if (!running) return
      running = false
      if (timer) clock.clearTimeout(timer)
      timer = null
      if (tasks.size) {
        let graceTimer
        const grace = new Promise(resolve => {
          graceTimer = clock.setTimeout(resolve, graceMs)
        })
        await Promise.race([Promise.allSettled([...tasks]), grace])
        clock.clearTimeout(graceTimer)
        for (const ctl of inFlight) ctl.abort()
        await Promise.allSettled([...tasks])
      }
      const waiters = idleWaiters
      idleWaiters = []
      for (const w of waiters) w()
    },

    enqueue,

    /**
     * Answers a tap (stops the button's spinner). One queued answer per query.
     * @param {number} chatId  chat of the tapped message (rows are per chat)
     * @param {string} callbackQueryId
     * @param {{ text?: string, showAlert?: boolean }} [opts]
     */
    answerCallback(chatId, callbackQueryId, { text, showAlert } = {}) {
      const params = { callback_query_id: String(callbackQueryId) }
      if (text) params.text = String(text).slice(0, 200)
      if (showAlert) params.show_alert = true
      return enqueue({ chatId, kind: 'callback', payload: { method: 'answerCallbackQuery', params } })
    },

    /**
     * Edits a message's text (and buttons) to a card. kind 'final' for the closing state of a card.
     * @param {number} chatId @param {number} messageId
     * @param {{ text: string, parse_mode?: string, reply_markup?: object }} card
     * @param {Partial<OutboxEntry>} [opts]
     */
    editText(chatId, messageId, card, opts = {}) {
      const { disable_notification, ...rest } = card ?? {}
      return enqueue({ kind: 'final', ...opts, chatId, payload: { method: 'editMessageText', params: { ...rest, message_id: messageId } } })
    },

    /**
     * editText() for a message that may be a picture: Telegram edits a picture's caption with a call of its own and
     * refuses the other one for certain, so the wrong guess costs one call and nothing is shown twice.
     * @param {number} chatId @param {number} messageId
     * @param {{ text: string, parse_mode?: string, reply_markup?: object }} card
     * @param {Partial<OutboxEntry>} [opts]
     */
    editCard(chatId, messageId, card, opts = {}) {
      const { text, disable_notification, ...rest } = card ?? {}
      const params = { ...rest, message_id: messageId }
      return enqueue({
        kind: 'final', ...opts, chatId,
        payload: { method: 'editMessageCaption', params: { ...params, caption: text }, fallback: { method: 'editMessageText', params: { ...params, text } } },
      })
    },

    /** Look at the queue now (after a store change made elsewhere, or after resume from sleep). */
    kick() {
      queueMicrotask(pump)
    },

    /** Sending continues after 'unauthorized' (call it with an api that has a valid token). */
    resume() {
      if (!paused) return
      paused = null
      emitState()
      queueMicrotask(pump)
    },

    /** Resolves once nothing can be sent right now and nothing is in flight (tests, shutdown). */
    whenIdle() {
      if (!running) return Promise.resolve()
      return new Promise(resolve => {
        idleWaiters.push(resolve)
        queueMicrotask(pump)
      })
    },

    /** End of the current 429 window, or null. MCP tools fail fast when it is far away (plan 6.4). */
    floodUntil() {
      return floodUntil > now() ? floodUntil : null
    },

    status,
  }
}
