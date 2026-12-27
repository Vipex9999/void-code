// Decides what goes to the phone, and when (plan 6.8, K9, K20, 8.7). Input: watcher events, presence reports from
// presence.cjs and a clock tick. Output: rendered cards in the outbox (store.enqueue), plus the request state the
// router reads.
//
// The rules, in the order they are applied:
// 1. Presence. "Away" = idle ≥ 3 min, screen locked, PC suspended, or no report from the desktop process (none
//    yet after a short start-up grace, or none for 30 s). A minimised window still counts as "here": presence comes
//    from the Electron main process, not from the window (plan 6.8).
// 2. Mode (settings.mode):
//    - 'away' (default, "Wenn ich nicht am PC bin"): while the user is here NOTHING is sent (acceptance 11).
//      Request cards wait in the store (state 'created'); the moment the user goes away they are sent, together
//      with one silent "Du bist weg · 2 Threads laufen" line.
//    - 'always' ("Immer"): while here, every message waits 45 s first; a request answered at the PC in that time
//      is never sent (its queued row is cancelled when T3 reports it closed). Away: at once.
//    - 'followed' ("Nur gefolgte"): only threads the user follows, with the 'always' timing.
// 3. Done cards ring only when the thread was involved (K9): the last user message came from Telegram, a Telegram
//    card was sent in this run, the thread is followed, or the user was away when a run of ≥ 3 min ended
//    (acceptance 12). settings.doneMode 'all' also sends uninvolved finishes, silently; 'none' sends none.
//    Mode 'always' counts every finish as involved: it is sent and rings (with the 45 s grace while here).
//    Background finishes (followed / long run while away) that end within a short time of each other become one
//    loud summary; the individual cards then arrive silently so their answers and buttons are still there.
//    Finishes of a conversation the user is having over Telegram are never delayed by batching.
// 4. Quiet hours: everything still goes out, silently; nothing is dropped; no nudges; at the end one loud
//    "Über Nacht: …" summary. Option: approvals still ring.
// 5. Detail level (full / summary / hint, per thread or global) and redaction: agent text is passed through
//    redactSecrets before it is rendered (titles, tasks, questions and quoted answers in render.mjs). A redacted approval never offers "Erlauben"; if redaction itself fails,
//    only a hint without content is sent (plan 8.7: "Scheitert der Schwärzer, wird nichts gesendet").
// 6. At most 10 result messages per thread and hour (30 in mode 'always'); above that the newest is held back and
//    sent once the hour frees up (one message in place of many). Request cards are never held back and do not use
//    up this budget: an agent waits on them.
// 7. One loud nudge after 20 min for a blocking request, only while away (or for a thread the user talks to over
//    Telegram), never in quiet hours (K20).
//
// Outbox rows written here (the outbox module sends them; see `outboxRow` below for the exact payload):
//   kind 'card'  request card (question, approval, plan, secret notice), dedupe 'card:<requestId>', priority card
//   kind 'edit'  closing or refreshing a sent card (editMessageText), dedupe 'close:<id>' / 'edit:<id>'
//   kind 'done'  done / error / limit card, dedupe 'done:<threadId>:<runId>' or 'capped:<threadId>'
//   kind 'nudge' K20 reminder as a reply to the card
//   kind 'info'  away line, batch summary, morning summary
// When a 'card' row is delivered, the outbox must call notifier.onCardSent(request_id, message_id).
import { PRIORITY } from './store.mjs'
import { composeDone, readFacts } from './donecard.mjs'
import { createLiveCards } from './livecards.mjs'
import { classifySoftQuestion } from './router.mjs'
import { classOf, createRequests, DEFAULT_DECISIONS } from './requests.mjs'
import { redactSecrets, shownAnswer } from './redact.mjs'
import { askedOf, isOlder, noteChange, stampCard } from './asked.mjs'
import {
  approvalCard,
  awayLine,
  closedCard,
  decodeCallback,
  doneBatch,
  errorCard,
  excerpt,
  limitCard,
  morningSummary,
  planCard,
  questionCard,
  reminderCard,
  secretNotice,
  stripMarkdown,
} from './render.mjs'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

export const DEFAULT_NOTIFIER_TIMING = Object.freeze({
  idleAwayMs: 3 * MINUTE, // plan 6.8
  presenceStaleMs: 30 * SECOND, // presence.cjs reports every 5 s; six missed reports = the desktop is gone
  presenceStartupGraceMs: 20 * SECOND, // give presence.cjs time to connect before "no report" means away
  graceMs: 45 * SECOND, // mode 'always' while here
  longRunMs: 3 * MINUTE, // K9 (d)
  involvedSlackMs: 30 * SECOND, // T3 stamps the user message a moment after our dispatch
  batchSettleMs: 30 * SECOND, // a background finish waits this long for others ...
  batchWindowMs: 2 * MINUTE, // ... but never longer than this after the first one (K9: "innerhalb von 2 min")
  nudgeAfterMs: 20 * MINUTE, // K20
  factsHoldMs: 6 * SECOND, // a finished run's text waits this long in the queue for its numbers (donecard.mjs reads for 5 s)
  rateCap: 10, // result messages per thread ...
  rateCapAlways: 30, // ... in mode 'always', where every finish of a thread the user works in at the PC counts
  rateWindowMs: HOUR, // ... and hour
  tickMs: 5 * SECOND,
  morningMaxDelayMs: 2 * HOUR, // a quiet period that ended longer ago (service was off) gets no summary
  quietSeenEveryMs: 10 * MINUTE,
})

export const DEFAULT_SETTINGS = Object.freeze({
  mode: 'away',
  detail: 'summary',
  doneMode: 'involved',
  quiet: Object.freeze({ enabled: true, from: '22:00', to: '07:00', approvalsLoud: false }),
  lang: 'de',
  timeZone: undefined,
  view: 'flat',
  mutedUntil: null,
  // Finished runs, /threads and /status as a small picture (falls back to text when it cannot be drawn).
  imageCards: true,
  // A silent card per running thread while the user is away, edited as it goes.
  liveCards: true,
  // Voice messages (lib/voice.mjs): transcribe the user's; answer with one when the user spoke ('voice'), always or never.
  voiceIn: true,
  // The transcript as a quiet reply to the voice note (off: the thread gets it, the chat stays calm).
  voiceEcho: false,
  voiceReplies: 'voice',
  voiceEngine: 'system',
  voiceName: '',
  voiceModel: '',
  voiceSpeed: 1.1,
})

const MODES = ['away', 'always', 'followed']
const DETAILS = ['full', 'summary', 'hint']
const DONE_MODES = ['involved', 'all', 'none']
const VOICE_REPLIES = ['off', 'voice', 'always']
const VOICE_ENGINES = ['system', 't3']
/** A voice or model name from the panel: short, one line. */
const voiceId = v => (typeof v === 'string' && v.length <= 160 && !/[\u0000-\u001f\u007f]/.test(v) ? v : '')
const QUIET_KEY = 'notifier.quiet'

/** Settings from config.json merged over the defaults; unknown values fall back to the default. */
export function resolveSettings(raw = {}) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const q = r.quiet && typeof r.quiet === 'object' ? r.quiet : {}
  const D = DEFAULT_SETTINGS
  return {
    mode: MODES.includes(r.mode) ? r.mode : D.mode,
    detail: DETAILS.includes(r.detail) ? r.detail : D.detail,
    doneMode: DONE_MODES.includes(r.doneMode) ? r.doneMode : D.doneMode,
    quiet: {
      enabled: typeof q.enabled === 'boolean' ? q.enabled : D.quiet.enabled,
      from: minutesOf(q.from) !== null ? q.from : D.quiet.from,
      to: minutesOf(q.to) !== null ? q.to : D.quiet.to,
      approvalsLoud: q.approvalsLoud === true,
    },
    lang: r.lang === 'en' ? 'en' : 'de',
    timeZone: typeof r.timeZone === 'string' && r.timeZone ? r.timeZone : undefined,
    view: r.view === 'topic' ? 'topic' : 'flat',
    mutedUntil: Number.isFinite(Number(r.mutedUntil)) && r.mutedUntil !== null ? Number(r.mutedUntil) : null,
    imageCards: typeof r.imageCards === 'boolean' ? r.imageCards : D.imageCards,
    liveCards: typeof r.liveCards === 'boolean' ? r.liveCards : D.liveCards,
    voiceIn: typeof r.voiceIn === 'boolean' ? r.voiceIn : D.voiceIn,
    voiceEcho: typeof r.voiceEcho === 'boolean' ? r.voiceEcho : D.voiceEcho,
    voiceReplies: VOICE_REPLIES.includes(r.voiceReplies) ? r.voiceReplies : D.voiceReplies,
    voiceEngine: VOICE_ENGINES.includes(r.voiceEngine) ? r.voiceEngine : D.voiceEngine,
    voiceName: voiceId(r.voiceName),
    voiceModel: voiceId(r.voiceModel),
    voiceSpeed: Number.isFinite(Number(r.voiceSpeed)) && Number(r.voiceSpeed) >= 0.75 && Number(r.voiceSpeed) <= 1.5 ? Number(r.voiceSpeed) : D.voiceSpeed,
  }
}

// ---- presence ----

/**
 * @typedef {{ lastReportAt: number|null, reportIdleMs: number, locked: boolean, suspended: boolean, gone: boolean }} PresenceData
 */

/**
 * Here or away, from the last presence.cjs report. Idle time is extrapolated from the report, so "idle 2:50"
 * becomes away 10 s later without waiting for the next report.
 * @param {PresenceData} p
 * @param {number} at
 * @param {{ idleAwayMs: number, presenceStaleMs: number, presenceStartupGraceMs: number }} T
 * @param {number} startedAt
 * @returns {{ state: 'here'|'away'|'unknown', reason: string }}
 */
export function presenceState(p, at, T, startedAt) {
  if (p.lastReportAt === null) return at - startedAt < T.presenceStartupGraceMs ? { state: 'unknown', reason: 'starting' } : { state: 'away', reason: 'no_desktop' }
  if (p.gone) return { state: 'away', reason: 'desktop_closed' }
  if (at - p.lastReportAt > T.presenceStaleMs) return { state: 'away', reason: 'no_desktop' }
  if (p.suspended) return { state: 'away', reason: 'suspended' }
  if (p.locked) return { state: 'away', reason: 'locked' }
  const idle = p.reportIdleMs + Math.max(0, at - p.lastReportAt)
  return idle >= T.idleAwayMs ? { state: 'away', reason: 'idle' } : { state: 'here', reason: 'active' }
}

// ---- quiet hours ----

/** 'HH:MM' → minutes after midnight, else null. */
export function minutesOf(hhmm) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm ?? '').trim())
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

/** Minutes after local midnight in the given (or the system's) time zone. */
export function localMinutes(at, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).formatToParts(new Date(at))
  const get = type => Number(parts.find(x => x.type === type)?.value ?? 0)
  return get('hour') * 60 + get('minute')
}

/** Whether `at` falls into quiet hours [from, to) (over midnight when from > to). from == to = never. */
export function isQuietAt(at, quiet, timeZone) {
  if (!quiet?.enabled) return false
  const from = minutesOf(quiet.from)
  const to = minutesOf(quiet.to)
  if (from === null || to === null || from === to) return false
  const m = localMinutes(at, timeZone)
  return from < to ? m >= from && m < to : m >= from || m < to
}

/** When the quiet hours that cover `at` end (epoch ms, on the minute), or null outside of them. */
export function quietEnd(at, quiet, timeZone) {
  if (!isQuietAt(at, quiet, timeZone)) return null
  const to = minutesOf(quiet.to)
  const end = at - (at % MINUTE) + ((to - localMinutes(at, timeZone) + 1440) % 1440) * MINUTE
  // In the night the clocks change the wall clock moves by an hour on the way there.
  const off = to - localMinutes(end, timeZone)
  return end + (off > 720 ? off - 1440 : off < -720 ? off + 1440 : off) * MINUTE
}

/** How many threads finished their latest run today, for the overview. Threads of the user only, no subagents. */
export function doneToday(threads, at, timeZone) {
  const day = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone })
  const today = day.format(at)
  return (threads ?? []).filter(th => th?.status === 'completed' && !th.subagent && !th.deleted && Number.isFinite(th.finishedAt) && day.format(th.finishedAt) === today).length
}

// ---- redaction (lib/redact.mjs) ----

/** Question texts and option labels redacted (option values stay untouched: they are what the answer sends). */
export function redactQuestions(questions) {
  let redacted = false
  const red = v => {
    if (typeof v !== 'string' || !v) return v
    const r = redactSecrets(v)
    redacted ||= r.redacted
    return r.text
  }
  const list = (Array.isArray(questions) ? questions : []).map(q => ({
    ...q,
    header: red(q?.header),
    question: red(q?.question),
    options: (Array.isArray(q?.options) ? q.options : []).map(o => ({ ...o, label: red(o?.label), description: red(o?.description) })),
  }))
  return { questions: list, redacted }
}

// ---- card inputs kept in the store ----

/**
 * The redacted texts an approval or plan card is built from, kept in request.steps_json, so the card can be built
 * again later without the watcher's detail (which lives in memory only): shown again after a loose "ja" (K6),
 * "🔎 Mehr zeigen", "📄 Ganzer Plan", a tap in the overview, or a card that waited across a restart or while the
 * switch was off. Questions keep their own steps_json (the question list). Texts are redacted before they are
 * stored, so every later reader gets what may leave the PC. If redaction fails nothing but the kind is kept and the
 * card stays deny-only (`redacted`).
 * @param {object|null} detail watcher RequestDetail
 * @returns {object|null} null for questions, secrets and unknown details
 */
export function cardInputs(detail) {
  if (!detail || (detail.cls !== 'approval' && detail.cls !== 'plan')) return null
  try {
    if (detail.cls === 'plan') {
      const red = redactSecrets(detail.markdown ?? '')
      return { markdown: red.text, redacted: red.redacted }
    }
    const a = detail.approval ?? {}
    const kind = a.requestKind ?? detail.kind ?? null
    const prompt = redactSecrets(a.prompt ?? '')
    const reason = redactSecrets(a.reason ?? '')
    const app = redactSecrets(a.appName ?? '')
    return {
      requestKind: kind,
      // Codex puts the command (plus "cwd …" lines) into the prompt; for other kinds the prompt is a description.
      ...(kind === 'command' ? { command: prompt.text } : { prompt: prompt.text }),
      reason: reason.text,
      appName: app.text || null,
      supportsFeedback: detail.supportsFeedback === true,
      redacted: prompt.redacted || reason.redacted || app.redacted,
    }
  } catch {
    return detail.cls === 'plan' ? { markdown: '', redacted: true } : { requestKind: detail.approval?.requestKind ?? detail.kind ?? null, redacted: true }
  }
}

/** Stores cardInputs(detail) on the request when they changed; cards that showed other ones are older ones then. Never throws. */
export function storeCardInputs(store, request, detail) {
  try {
    const inputs = cardInputs(detail)
    if (!inputs || !request?.id) return request
    if (JSON.stringify(request.steps_json ?? null) === JSON.stringify(inputs)) return request
    const next = store.updateRequest(request.id, { steps_json: inputs }) ?? request
    // The first inputs of a new request are no change: nothing was shown before.
    if (request.steps_json != null) noteChange(store, request, next)
    return next
  } catch {
    return request
  }
}

/** What renderRequestCard reads when the watcher's detail is gone: the stored inputs as a detail. */
function storedDetail(r) {
  const s = r?.steps_json
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null
  const cls = classOf(r)
  if (cls === 'plan') return { cls, markdown: typeof s.markdown === 'string' ? s.markdown : '', stored: true, redacted: s.redacted === true }
  if (cls !== 'approval') return null
  return {
    cls,
    kind: s.requestKind ?? r.kind,
    approval: { requestKind: s.requestKind ?? r.kind, prompt: s.command ?? s.prompt ?? '', reason: s.reason ?? '', appName: s.appName ?? undefined },
    supportsFeedback: s.supportsFeedback === true,
    stored: true,
    redacted: s.redacted === true,
  }
}

/** A card as a reply to the user's message (Telegram shows it quoted above the card); unchanged without one. */
export function quoting(msg, messageId) {
  const mid = Number(messageId)
  if (!msg || !Number.isSafeInteger(mid) || mid <= 0) return msg
  return { ...msg, reply_parameters: { message_id: mid, allow_sending_without_reply: true } }
}

// ---- involvement (K9) ----

/**
 * Was the user involved in this run? (a) the last user message came over Telegram, (b) a Telegram card was sent
 * during this run, (c) the thread is followed, (d) the user was away when a run of ≥ 3 min ended.
 * @param {{ link: object|null, info: object|null, runId: string, durationMs: number|null, away: boolean,
 *   longRunMs?: number, involvedSlackMs?: number }} o
 * @returns {{ involved: boolean, reasons: ('telegram'|'card'|'followed'|'away_long')[] }}
 */
/**
 * Whether the thread's conversation runs over Telegram: its latest user message came from Telegram. Answers and
 * questions of such a thread go to the phone whatever the PC's presence says (the user may be away without the PC
 * being idle yet), until the user writes in the thread at the PC again.
 */
export function onTelegram({ link, info, involvedSlackMs = DEFAULT_NOTIFIER_TIMING.involvedSlackMs }) {
  const lastIn = Number(link?.last_in_at)
  if (link?.last_in_at == null || !Number.isFinite(lastIn)) return false
  const userAt = info?.latestUserMessageAt
  return userAt == null || lastIn >= userAt - involvedSlackMs
}

/**
 * Whether the user's last word to this thread was a Telegram voice message (responder sets last_voice_at, a typed
 * message or answer clears it), and nothing was written at the PC since: then its answer may come spoken (7.2).
 */
export function spokeLast(link, info, involvedSlackMs = DEFAULT_NOTIFIER_TIMING.involvedSlackMs) {
  const spoke = Number(link?.last_voice_at)
  if (link?.last_voice_at == null || !Number.isFinite(spoke) || spoke <= 0) return false
  const userAt = Number(info?.latestUserMessageAt)
  return !Number.isFinite(userAt) || info?.latestUserMessageAt == null || spoke >= userAt - involvedSlackMs
}

export function involvement({ link, info, runId, durationMs, away, longRunMs = DEFAULT_NOTIFIER_TIMING.longRunMs, involvedSlackMs = DEFAULT_NOTIFIER_TIMING.involvedSlackMs }) {
  const reasons = []
  if (onTelegram({ link, info, involvedSlackMs })) reasons.push('telegram')
  if (link?.involved_run_id && runId && String(link.involved_run_id) === String(runId)) reasons.push('card')
  if (link?.follow === true) reasons.push('followed')
  if (away && Number.isFinite(durationMs) && durationMs >= longRunMs) reasons.push('away_long')
  return { involved: reasons.length > 0, reasons }
}

/**
 * One outbox row. payload_json is what the outbox sends:
 *   { method: 'sendMessage'|'editMessageText', params: {text, parse_mode, disable_notification?, reply_markup?,
 *     message_id? (edits), reply_parameters? (nudges)}, record?: {kind, thread_id, request_id, excerpt, loud},
 *     asked?: what a request card asks for (lib/asked.mjs) }
 * The outbox adds chat_id (and message_thread_id from topic_id) to params, and after a successful send stores
 * `record` with store.recordSent({chat_id, message_id, topic_id, ...record}).
 */
export function outboxRow({ chatId, kind, method = 'sendMessage', params, record = null, loud = false, priority, dedupeKey = null, threadId = null, requestId = null, notBefore = null, topicId = null, asked = null }) {
  const p = { ...params }
  if (method === 'editMessageText') delete p.disable_notification
  else p.disable_notification = !loud
  return {
    chat_id: chatId,
    topic_id: topicId ?? null,
    kind,
    payload_json: { method, params: p, ...(record ? { record } : {}), ...(asked ? { asked } : {}) },
    loud: Boolean(loud),
    priority,
    dedupe_key: dedupeKey,
    thread_id: threadId,
    request_id: requestId,
    // Always present: a dedupe replacement must also clear an earlier grace delay (store.enqueue updates in place).
    not_before: notBefore ?? null,
  }
}

/**
 * An outbox row as an image card (C1): sendPhoto with the caption, the picture drawn by the outbox at send time, and
 * the text card as the fallback (no renderer, no font, or a picture Telegram refuses).
 * @param {ReturnType<typeof outboxRow>} row the text card's row
 * @param {{ spec: object, caption: { text: string, parse_mode?: string, reply_markup?: object, reply_parameters?: object } }} image
 */
export function photoRow(row, image) {
  const text = row.payload_json
  const p = { caption: image.caption.text, parse_mode: image.caption.parse_mode ?? 'HTML', disable_notification: text.params.disable_notification }
  if (image.caption.reply_markup) p.reply_markup = image.caption.reply_markup
  if (text.params.reply_parameters) p.reply_parameters = text.params.reply_parameters
  return {
    ...row,
    payload_json: {
      method: 'sendPhoto',
      params: p,
      image: image.spec,
      fallback: { method: text.method, params: text.params, ...(text.record ? { record: text.record } : {}) },
      ...(text.record ? { record: text.record } : {}),
    },
  }
}

/** Whether a rendered approval card still offers "Erlauben" (it does not when content was cut, hidden or redacted). */
function offersAllow(msg) {
  const rows = msg?.reply_markup?.inline_keyboard ?? []
  return rows.flat().some(b => decodeCallback(b?.callback_data)?.choice === 'accept')
}

/**
 * @param {object} deps
 * @param {object} deps.store            store.mjs
 * @param {ReturnType<typeof createRequests>} [deps.requests]
 * @param {{ thread(id: string): object|null, threads(): object[] }} [deps.watcher]  for titles, run state
 * @param {{ now(): number, setTimeout: Function, clearTimeout: Function }} [deps.clock]
 * @param {Function|object} [deps.log]
 * @param {object|(() => object)} [deps.settings]  see DEFAULT_SETTINGS
 * @param {Partial<typeof DEFAULT_NOTIFIER_TIMING>} [deps.timing]
 * @param {(row: object) => unknown} [deps.enqueue]  default store.enqueue
 * @param {(threadId: string, fields: string[]) => Promise<object>} [deps.read]  slices of a thread's projection, for the
 *   numbers of a finished run; without it the card has its text alone
 * @param {(o: { instanceId?: string|null, model?: string|null }) => Promise<import('./limits.mjs').Account[]>} [deps.limits]
 * @param {(spec: object) => boolean} [deps.drawable]  whether a picture can be drawn with the fonts of this PC
 * @param {(threadId: string) => Promise<object>} [deps.plans]  a thread's plans and runs, for the live card's tasks
 * @param {Partial<import('./livecards.mjs').LIVE_TIMING>} [deps.liveTiming]
 * @param {(o: { threadId: string, runId: string, text: string, replyTo: number|null, notBefore: number|null, lang: string }) => unknown} [deps.speak]
 *   the answer as a voice message (service: lib/voice.mjs, then sendVoice); called after the text card is queued
 */
export function createNotifier({ store, requests, watcher = null, clock = globalThis, log, settings = {}, timing = {}, enqueue = null, plans = null, liveTiming = {}, speak = null, read = null, limits = null, drawable = undefined } = {}) {
  if (!store) throw new TypeError('notifier: store required')
  const T = { ...DEFAULT_NOTIFIER_TIMING, ...timing }
  const now = () => (typeof clock.now === 'function' ? clock.now() : Date.now())
  const req = requests ?? createRequests({ store, clock: { now }, log })
  const put = enqueue ?? (row => store.enqueue(row))
  const logger = (level, message) => {
    try {
      if (typeof log === 'function') log(level, message)
      else if (log && typeof log[level] === 'function') log[level](message)
    } catch {}
  }
  const startedAt = now()
  /** @type {PresenceData} */
  const pres = { lastReportAt: null, reportIdleMs: 0, locked: false, suspended: false, gone: false }
  let lastState = 'unknown'
  const details = new Map() // requestId → RequestDetail (texts not kept in the store)
  // requestId → not_before of a card still waiting out the grace period (mode always/followed while here). Only
  // these may be pulled forward when the user leaves; a card already due may be in flight and must not be re-queued.
  const graceUntil = new Map()
  // dedupe key → outbox row of a result waiting out the grace period (mode always/followed while here). Like the
  // cards above, these are pulled forward when the user leaves or the PC sleeps or quits, so a result is not stuck
  // in the outbox until the next start.
  const graceDone = new Map()
  // dedupe key → { item, loud, notBefore, heldUntil } of a result whose numbers are still being read. Its text lies in the
  // queue already, so a crash loses nothing; the finished card replaces it there.
  const waiting = new Map()
  const sends = new Map() // threadId → send times in the rate window
  let batch = null // { items, firstAt, lastAt }
  let timer = null
  let running = false

  const cfg = () => resolveSettings(typeof settings === 'function' ? settings() : settings)
  const owner = () => {
    try {
      return store.getOwner()
    } catch {
      return null
    }
  }
  const presence = (at = now()) => presenceState(pres, at, T, startedAt).state
  // D1, D2: the silent card of a running thread while the user is away. Only for a run whose finish would reach
  // the phone; deleted before that thread's next card goes out, so the new one is the newest message and rings.
  const live = createLiveCards({
    store,
    clock: { now },
    log: logger,
    owner,
    settings: () => cfg(),
    presence,
    threads: () => watcher?.threads?.() ?? [],
    plans,
    threadRef: (threadId, link) => threadRef(threadId, link),
    involved: (view, durationMs) => {
      const s = cfg()
      if (s.mode === 'always') return true
      if (s.doneMode === 'none') return false
      if (s.doneMode === 'all') return true
      return involvement({ link: store.getThreadLink(view.id), info: view, runId: view.runId, durationMs, away: true, longRunMs: T.longRunMs, involvedSlackMs: T.involvedSlackMs }).involved
    },
    viaTelegram: view => onTelegram({ link: store.getThreadLink(view.id), info: view, involvedSlackMs: T.involvedSlackMs }),
    put,
    timing: liveTiming,
  })
  const quietNow = (s, at) => isQuietAt(at, s.quiet, s.timeZone)
  const mutedNow = (s, link, at) => (s.mutedUntil !== null && s.mutedUntil > at) || (link?.muted_until != null && Number(link.muted_until) > at)
  const validDetail = d => (DETAILS.includes(d) ? d : null)

  /** A loud message becomes silent in quiet hours (unless it is an approval and approvals stay loud) and when muted. */
  function finalLoud(base, s, link, at, cls = null) {
    if (!base) return false
    if (mutedNow(s, link, at)) return false
    if (quietNow(s, at)) return cls === 'approval' && s.quiet.approvalsLoud
    return true
  }

  function event(action, threadId, detail) {
    try {
      store.logEvent({ action, actor: 'notifier', channel: 'telegram', thread_id: threadId ?? null, detail })
    } catch {}
  }

  // ---- threads ----

  function ensureLink(threadId) {
    const info = watcher?.thread?.(threadId) ?? null
    const fields = {}
    if (info?.title) fields.title_cache = info.title
    if (info?.provider) fields.provider = info.provider
    if (info?.projectId) fields.project_id = info.projectId
    if (info?.project) fields.project_name = info.project
    return store.ensureThreadLink(threadId, fields)
  }

  /** The link if the thread has one; a live thread gets one (a handle) on demand, a removed one does not. */
  function linkFor(threadId) {
    const link = store.getThreadLink(threadId)
    if (link && link.handle_reserved_until == null) return ensureLink(threadId)
    if (link) return link
    return watcher?.thread?.(threadId) ? ensureLink(threadId) : null
  }

  function threadRef(threadId, link) {
    const info = watcher?.thread?.(threadId) ?? null
    return {
      provider: info?.provider ?? link?.provider ?? null,
      model: info?.model ?? null,
      project: info?.project ?? link?.project_name ?? null,
      title: info?.title ?? link?.title_cache ?? null,
      handle: link?.handle ?? null,
      topicId: link?.topic_id ?? null,
    }
  }

  // ---- rate cap ----

  function rateWindow(threadId, at) {
    const list = (sends.get(threadId) ?? []).filter(t => at - t < T.rateWindowMs)
    sends.set(threadId, list)
    return list
  }
  const countSend = (threadId, at) => rateWindow(threadId, at).push(at)

  // ---- request cards ----

  /**
   * Renders the card for a request. Never throws: if redaction or rendering fails, a content-free hint is returned.
   * @returns {{ msg: object, redacted: boolean, excerpt: string }}
   */
  function renderRequestCard(r, d0, s, link) {
    const d = d0 ?? storedDetail(r)
    const lang = s.lang
    const view = s.view
    const thread = threadRef(r.thread_id, link)
    const detail = validDetail(link?.detail) ?? s.detail
    const cls = classOf(r)
    const cardId = String(r.id)
    try {
      if (cls === 'secret') return { msg: secretNotice({ lang, thread }), redacted: false, excerpt: '' }
      if (cls === 'question') {
        const source = Array.isArray(r.steps_json) && r.steps_json.length ? r.steps_json : d?.questions ?? []
        const { questions, redacted } = redactQuestions(source)
        const msg = questionCard({ lang, thread, cardId, questions, step: r.step_index ?? 0, answers: Array.isArray(r.answers_json) ? r.answers_json : [], view })
        return { msg, redacted, excerpt: excerpt(questions[0]?.question ?? questions[0]?.header ?? '', 120) }
      }
      if (cls === 'plan') {
        const red = redactSecrets(d?.markdown ?? '')
        return { msg: planCard({ lang, thread, cardId, markdown: red.text, detail, view }), redacted: red.redacted || d?.redacted === true, excerpt: excerpt(stripMarkdown(red.text), 120) }
      }
      const a = d?.approval ?? {}
      const kind = a.requestKind ?? r.kind
      const prompt = redactSecrets(a.prompt ?? '')
      const reason = redactSecrets(a.reason ?? '')
      const decisions = Array.isArray(r.allowed_decisions_json) && r.allowed_decisions_json.length ? r.allowed_decisions_json : DEFAULT_DECISIONS
      const msg = approvalCard({
        lang,
        thread,
        cardId,
        requestKind: kind,
        // Codex puts the command (plus "cwd …" lines) into the prompt; for other kinds the prompt is a description.
        ...(kind === 'command' ? { command: prompt.text } : { prompt: prompt.text }),
        reason: reason.text,
        appName: a.appName ?? undefined,
        options: decisions.map(decision => ({ decision })),
        supportsFeedback: d?.supportsFeedback === true,
        // Stored inputs are redacted already; their flag says whether the original had secrets.
        redacted: prompt.redacted || reason.redacted || d?.redacted === true,
        detail,
        fullAccess: watcher?.thread?.(r.thread_id)?.runtimeMode === 'full-access',
        view,
      })
      // Whatever kept "Erlauben" off the card (cut, hidden characters, redacted, hint) must also keep a typed
      // "ja" from approving: the router reads `redacted`.
      return { msg, redacted: !offersAllow(msg), excerpt: excerpt(kind, 60) }
    } catch (err) {
      logger('error', `notifier: card for request ${r.id} failed, sending a hint only: ${err?.message ?? err}`)
      const msg = cls === 'approval'
        ? approvalCard({ lang, thread, cardId, detail: 'hint', options: (r.allowed_decisions_json ?? DEFAULT_DECISIONS).map(decision => ({ decision })) })
        : reminderCard({ lang, thread, what: cls === 'plan' ? 'plan' : cls === 'secret' ? 'secret' : 'question' })
      return { msg, redacted: true, excerpt: '' }
    }
  }

  /**
   * Sends (or holds) the card of a request in state 'created'. With force, a request whose card waits in the outbox
   * (grace period) is sent again at once — the caller cancelled the queued row first.
   * @returns {string} what happened: queued | held | not_followed | no_owner | soft | not_new
   */
  function considerCard(r, { detail, force = false } = {}) {
    if (!r) return 'missing'
    if (r.state !== 'created' && !(force && r.state === 'queued')) return 'not_new'
    // With force the caller already cancelled the queued row. A request that is not sent again now must go back to
    // 'created', or it would stay 'queued' without a row and never be sent (flushHeld only re-sends 'created' ones
    // and 'queued' ones still inside their grace).
    const bail = why => {
      if (force && r.state === 'queued') {
        req.cardFailed(r.id, { final: false })
        graceUntil.delete(r.id)
      }
      return why
    }
    const cls = classOf(r)
    if (cls === 'soft') return bail('soft')
    const o = owner()
    if (!o) return bail('no_owner')
    const s = cfg()
    const at = now()
    const link = ensureLink(r.thread_id)
    if (s.mode === 'followed' && !link.follow) return bail('not_followed')
    const p = presence(at)
    let notBefore = null
    // A thread the user talks to over Telegram asks over Telegram at once, at the PC or not.
    const viaTelegram = onTelegram({ link, info: watcher?.thread?.(r.thread_id) ?? null, involvedSlackMs: T.involvedSlackMs })
    if (p !== 'away' && !viaTelegram) {
      if (s.mode === 'away') return bail('held') // flushed when the user leaves (onAway)
      notBefore = at + T.graceMs
    }
    const d = detail ?? details.get(r.id) ?? null
    const card = renderRequestCard(r, d, s, link)
    live.retire(r.thread_id)
    if (cls === 'approval' || card.redacted) req.markRedacted(r.id, card.redacted)
    const loud = finalLoud(card.msg.disable_notification === false, s, link, at, cls)
    put(outboxRow({
      chatId: o.chat_id,
      kind: 'card',
      params: card.msg,
      record: { kind: cls === 'secret' ? 'info' : 'card', thread_id: r.thread_id, request_id: r.id, excerpt: card.excerpt, loud },
      loud,
      priority: PRIORITY.card,
      dedupeKey: `card:${r.id}`,
      threadId: r.thread_id,
      requestId: r.id,
      notBefore,
      topicId: link.topic_id,
      asked: askedOf(store.getRequest(r.id)),
    }))
    if (notBefore) graceUntil.set(r.id, notBefore)
    else graceUntil.delete(r.id)
    if (r.state === 'created') req.cardQueued(r.id)
    // K9 (b): a card in this run makes its finish ring.
    const runId = d?.runId ?? watcher?.thread?.(r.thread_id)?.runId ?? null
    const patch = {}
    if (runId) patch.involved_run_id = String(runId)
    if (loud) patch.last_loud_out_at = at
    if (Object.keys(patch).length) store.updateThreadLink(r.thread_id, patch)
    event('card', r.thread_id, { request: r.id, cls, loud, delayed: Boolean(notBefore) })
    return 'queued'
  }

  /** The user left: held cards go out now, cards waiting out the 45 s grace too. */
  function flushHeld() {
    for (const r of store.listOpenRequests({ states: ['created', 'queued'] })) {
      if (r.state === 'created') considerCard(r)
      // Still waiting out the grace: re-queue under the same dedupe key, which replaces the queued row in place.
      // Cancel first (like a changed request): considerCard(force) may hold the card back, and a request put back to
      // 'created' must not keep a live row. A row already sending stays as it is.
      else if ((graceUntil.get(r.id) ?? 0) > now() && store.cancelOutbox({ dedupe_key: `card:${r.id}` }) > 0) considerCard(r, { force: true })
    }
    releaseGraceDone()
  }

  /** Results still waiting out the grace go out now (same dedupe key: the queued row is replaced in place). */
  function releaseGraceDone(at = now()) {
    for (const [key, row] of graceDone) {
      graceDone.delete(key)
      const job = waiting.get(key)
      if (job) {
        // Its numbers come within seconds; then it goes without the grace.
        job.notBefore = null
        continue
      }
      // A row already due may be in flight or sent; putting it again would send it twice.
      if (!(row.not_before > at)) continue
      try {
        put({ ...row, not_before: null })
      } catch (err) {
        logger('error', `notifier: releasing a delayed result failed: ${err?.message ?? err}`)
      }
    }
  }

  function sendAwayLine(at) {
    const o = owner()
    if (!o) return
    const s = cfg()
    const live = (watcher?.threads?.() ?? []).filter(t => t.live && !t.archived && !t.deleted && !t.subagent)
    const running = []
    for (const t of live) {
      const link = ensureLink(t.id)
      if (s.mode === 'followed' && !link.follow) continue
      running.push(threadRef(t.id, link))
    }
    if (!running.length) return
    put(outboxRow({ chatId: o.chat_id, kind: 'info', params: awayLine({ lang: s.lang, running }), record: { kind: 'info', thread_id: null, request_id: null, excerpt: 'away', loud: false }, loud: false, priority: PRIORITY.info, dedupeKey: 'away-line' }))
    event('away_line', null, { running: running.length })
  }

  function checkTransition(at = now()) {
    const next = presence(at)
    if (next === lastState) return
    const prev = lastState
    lastState = next
    event('presence', null, { from: prev, to: next, reason: presenceState(pres, at, T, startedAt).reason })
    if (next !== 'away') return
    flushHeld()
    // "Du bist weg" only on a real change from here to away, not when start-up finds nobody at the PC.
    if (prev === 'here') sendAwayLine(at)
  }

  // ---- closing and refreshing cards ----

  function editCard(r, params, dedupeKey, asked = null) {
    const o = owner()
    if (!o || !r.card_message_id) return
    const link = store.getThreadLink(r.thread_id)
    const p = { message_id: r.card_message_id, text: params.text, parse_mode: params.parse_mode ?? 'HTML' }
    if (params.reply_markup) p.reply_markup = params.reply_markup
    put(outboxRow({ chatId: o.chat_id, kind: 'edit', method: 'editMessageText', params: p, loud: false, priority: PRIORITY.card, dedupeKey, threadId: r.thread_id, requestId: r.id, topicId: link?.topic_id ?? null, asked }))
  }

  /** The card on the phone shows what the request asks for now. */
  function refreshCard(r, detail) {
    const card = renderRequestCard(r, detail, cfg(), store.getThreadLink(r.thread_id))
    if (classOf(r) === 'approval' || card.redacted) req.markRedacted(r.id, card.redacted)
    const asked = askedOf(store.getRequest(r.id))
    editCard(r, isOlder(store, r.id, r.card_message_id) ? stampCard(card.msg, asked) : card.msg, `edit:${r.id}`, asked)
  }

  function applyEffect(eff) {
    if (!eff?.request) return
    const r = eff.request
    if (eff.type === 'opened') {
      let now = r
      if (eff.detail) {
        details.set(r.id, eff.detail)
        now = storeCardInputs(store, r, eff.detail)
      }
      if (eff.created || eff.reopened || r.state === 'created') considerCard(r, { detail: eff.detail })
      // It changed while the service was away.
      else if (r.state === 'open' && r.card_message_id && askedOf(now) !== askedOf(r)) refreshCard(now, eff.detail)
      return
    }
    if (eff.type === 'changed') {
      if (eff.detail) {
        details.set(r.id, eff.detail)
        storeCardInputs(store, r, eff.detail)
      }
      if (r.state === 'open' && r.card_message_id) refreshCard(r, eff.detail)
      else if (r.state === 'queued' && store.cancelOutbox({ dedupe_key: `card:${r.id}` }) > 0) {
        considerCard(r, { detail: eff.detail, force: true })
      }
      return
    }
    if (eff.type === 'closed') {
      details.delete(r.id)
      graceUntil.delete(r.id)
      // A card (or nudge) still waiting in the outbox is no longer needed: answered at the PC first.
      store.cancelOutbox({ request_id: r.id })
      if (!eff.card || !r.card_message_id) return
      const s = cfg()
      const link = store.getThreadLink(r.thread_id)
      const answer = shownAnswer(r.steps_json, eff.card.answer)
      const msg = closedCard({ lang: s.lang, thread: threadRef(r.thread_id, link), state: eff.card.state, answer, via: eff.card.via, at: eff.card.at, timeZone: s.timeZone, view: s.view })
      editCard(r, msg, `close:${r.id}`)
      event('card_closed', r.thread_id, { request: r.id, state: eff.card.state })
    }
  }

  // ---- finished runs ----

  function handleFinish(e) {
    const at = now()
    const s = cfg()
    const threadId = e.threadId
    // A stop, a cancel or a rollback is the user's own doing (at the PC, or Telegram's Stopp, which the responder
    // confirms itself); nothing to report.
    if (!['completed', 'failed', 'limit'].includes(e.outcome)) return skip('outcome')
    const info = watcher?.thread?.(threadId) ?? null
    if (info?.subagent) return skip('subagent')
    const o = owner()
    if (!o) return skip('no_owner')
    const p = presence(at)
    const before = store.getThreadLink(threadId)
    // Unknown presence (start-up) counts as away here: a missed finish is worse than an extra one. A thread the user
    // talks to over Telegram answers there too, even while the PC still counts the user as here.
    const away = p !== 'here' || onTelegram({ link: before, info, involvedSlackMs: T.involvedSlackMs })
    const inv = involvement({ link: before, info, runId: e.runId, durationMs: e.durationMs, away, longRunMs: T.longRunMs, involvedSlackMs: T.involvedSlackMs })
    // T3 stopped going on by itself after a usage limit. Said once, and not when the thread has moved on meanwhile.
    const gaveUp = e.outcome === 'limit' && Boolean(e.limit?.gaveUp)
    if (gaveUp) {
      if (info && (info.archived || info.deleted || info.live || info.runId !== e.runId || info.latestUserMessageAt > e.completedAt)) return skip('moved_on')
      if (alreadySaid(threadId, e.runId)) return skip('same_limit')
      // Whoever was told of this limit hears how it ended, whatever this short refused run alone would count for.
      withdrawPromise(threadId, [e.runId, ...e.limit.gaveUp])
      if (limitTold(threadId, e.limit.gaveUp, at)) inv.involved = true
    }
    // "Immer" means every finished run reaches the phone and rings, also of threads the user only works in at the PC
    // (found in use: with the default doneMode 'involved' nothing of those ever arrived).
    if (s.mode === 'always' && !inv.involved) {
      inv.involved = true
      inv.reasons.push('always')
    }
    if (s.mode === 'away' && !away) return skip('present')
    if (s.mode === 'followed' && before?.follow !== true) return skip('not_followed')
    if (s.doneMode === 'none' && e.outcome === 'completed') return skip('done_off')
    if (!inv.involved && s.doneMode !== 'all') return skip('not_involved')
    if (!gaveUp && e.limit?.refused && limitTold(threadId, e.limit.refused, at)) return skip('same_limit')

    const link = ensureLink(threadId)
    const thread = threadRef(threadId, link)
    const detail = validDetail(link.detail) ?? s.detail
    live.retire(threadId)
    let msg
    let compose = null
    let softQuestion = null
    let preview = ''
    let spoken = null
    let extra = null
    if (e.outcome === 'completed') {
      let text = ''
      let level = detail
      try {
        text = redactSecrets(e.text ?? '').text
      } catch {
        level = 'hint' // the redactor failed: no content leaves the PC
      }
      if (e.text) {
        const c = classifySoftQuestion(e.text)
        if (c.soft) softQuestion = c.question
      }
      spoken = { text, level }
      preview = level === 'hint' ? '' : excerpt(stripMarkdown(text), 120)
      const card = {
        lang: s.lang, thread, view: s.view, loud: inv.involved, timeZone: s.timeZone,
        source: e.text ?? '', text, detail: level, asksBack: Boolean(softQuestion),
        durationMs: e.durationMs, startedAt: e.startedAt, completedAt: e.completedAt,
        // The files are counted in the folder: someone else's work there is among them.
        shared: Boolean(info?.cwd) && (watcher?.threads?.() ?? []).some(t => t.id !== threadId && t.live && !t.subagent && t.cwd === info.cwd),
      }
      compose = (facts, pictures) => composeDone({ ...card, facts, pictures, now: now() }, drawable)
    } else if (e.outcome === 'failed') {
      let message = ''
      try {
        message = redactSecrets(e.error?.message ?? '').text
      } catch {}
      msg = errorCard({ lang: s.lang, thread, errorClass: e.error?.errorClass ?? undefined, message, detail, view: s.view, loud: inv.involved })
    } else {
      const card = { lang: s.lang, thread, resetAt: e.limit?.resetAt ?? undefined, now: at, timeZone: s.timeZone, view: s.view, loud: inv.involved }
      const autoResume = e.limit?.autoResume === true
      msg = limitCard({ ...card, autoResume, gaveUp })
      // A card that promises keeps its text without the promise, for when T3 gives up.
      if (gaveUp) extra = { gaveUp: true }
      else if (autoResume) extra = { promise: { runId: e.runId, without: limitCard(card).text } }
    }
    // The answer to a message from Telegram quotes that message, so one sees at once what it answers.
    const quoted = inv.reasons.includes('telegram') ? link.last_in_mid : null
    // The words first; finishItem() adds the numbers and the picture once they are known.
    if (compose) msg = compose(undefined, false).msg
    msg = quoting(msg, quoted)

    // A soft question only exists while its card is in the chat (router level 7 needs it to be a loud bot message).
    const soft = softQuestion ? req.openSoft({ threadId, runId: e.runId, question: softQuestion }) : null
    if (quietNow(s, at) && e.outcome === 'completed') recordQuietDone(threadId, e.durationMs)

    const item = {
      threadId,
      runId: e.runId,
      durationMs: e.durationMs,
      msg,
      image: null,
      compose,
      quoted,
      extra,
      // Nothing is read for a text that stays on the PC or a question back: their card would not show it.
      facts: compose && read && !softQuestion && spoken.level !== 'hint' ? readFacts({ threadId, runId: e.runId, provider: info?.provider, model: info?.model }, { read, limits, clock: { now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout }, timing }) : null,
      then: null,
      link,
      record: { kind: 'card', thread_id: threadId, request_id: soft?.id ?? null, excerpt: preview, loud: false },
      notBefore: !away && s.mode !== 'away' ? at + T.graceMs : null,
    }
    const loud = finalLoud(inv.involved, s, link, at)
    // Background finishes (no conversation going on over Telegram) wait briefly for others to ring once.
    const conversation = inv.reasons.includes('telegram') || inv.reasons.includes('card')
    // A batch only helps while other threads may still finish; a lone finish goes straight into the (persisted)
    // outbox instead of waiting in memory, where a sleeping or quitting PC would delay or lose it.
    const othersLive = (watcher?.threads?.() ?? []).some(t => t.id !== threadId && t.live && !t.archived && !t.deleted && !t.subagent)
    if (e.outcome === 'completed' && loud && away && !conversation && (batch || othersLive)) {
      if (!batch) batch = { items: [], firstAt: at, lastAt: at }
      batch.items.push(item)
      batch.lastAt = at
      event('done_batched', threadId, { run: e.runId })
      return
    }
    // The voice comes after the card, so it waits with it.
    if (spoken) item.then = () => speakAnswer(item, spoken, { info, quoted })
    event('done', threadId, { run: e.runId, outcome: e.outcome, loud, reasons: inv.reasons })
    if (gaveUp) event('limit_gave_up', threadId, { run: e.runId })
    sendResult(item, loud, at)

    function skip(reason) {
      event('done_skipped', threadId, { run: e.runId, outcome: e.outcome, reason })
    }
  }

  /**
   * Whether one of these runs already told of the limit. T3 tries again by itself, up to three times, and each refused
   * try would bring the same card once more. Read from the store, so a restart in between changes nothing.
   */
  function limitTold(threadId, runIds, at) {
    try {
      return store.listEvents({ threadId, since: at - 7 * 24 * 60 * 60_000, limit: 1000 })
        .some(({ action, detail }) => action === 'done' && detail?.outcome === 'limit' && runIds.includes(detail.run))
    } catch {
      return false // a card too many is better than none
    }
  }

  function alreadySaid(threadId, runId) {
    try {
      return store.listEvents({ threadId, since: now() - 7 * 24 * 60 * 60_000, limit: 1000 })
        .some(({ action, detail }) => action === 'limit_gave_up' && detail?.run === runId)
    } catch {
      return false
    }
  }

  /** The limit cards of these runs no longer say that it goes on by itself: a waiting one is changed, a sent one edited. */
  function withdrawPromise(threadId, runIds) {
    const o = owner()
    if (!o) return
    for (const row of store.threadOutbox(threadId)) {
      const { promise, ...payload } = row.payload_json ?? {}
      if (!promise || !runIds.includes(promise.runId)) continue
      if (row.state === 'queued') {
        const changed = { ...payload, params: { ...payload.params, text: promise.without } }
        store.enqueue({ chat_id: row.chat_id, kind: row.kind, dedupe_key: row.dedupe_key, payload_json: changed })
        // A card waiting out the grace period is put again when the user leaves: with the new text.
        const held = graceDone.get(row.dedupe_key)
        if (held) graceDone.set(row.dedupe_key, { ...held, payload_json: changed })
        continue
      }
      const messageId = row.result_mids_json?.at(-1)
      if (row.state !== 'sent' || !messageId) continue
      put(outboxRow({ chatId: row.chat_id, kind: 'edit', method: 'editMessageText', params: { message_id: messageId, text: promise.without, parse_mode: payload.params.parse_mode }, priority: PRIORITY.card, dedupeKey: `limit:${row.chat_id}:${messageId}`, threadId, topicId: row.topic_id }))
    }
  }

  /** The user went on, or put the thread away, before the notice left: it is not sent any more. */
  function dropGaveUp(threadId) {
    for (const row of store.threadOutbox(threadId)) {
      if (row.state !== 'queued' || !row.payload_json?.gaveUp) continue
      store.cancelOutbox({ id: row.id })
      graceDone.delete(row.dedupe_key)
    }
  }

  /**
   * 7.2: the answer also as a voice message, when the user spoke to this thread last (voiceReplies 'voice') or always.
   * Only text that may leave the PC (not detail 'hint', the redactor worked). The text card stays and goes first; the
   * voice follows silently, and a voice that fails costs only the voice.
   */
  function speakAnswer(item, { text, level }, { info, quoted }) {
    if (!speak) return
    const s = cfg()
    if (s.voiceReplies === 'off' || level === 'hint' || !String(text ?? '').trim()) return
    if (s.voiceReplies === 'voice' && !spokeLast(item.link, info, T.involvedSlackMs)) return
    try {
      speak({ threadId: item.threadId, runId: item.runId, text, replyTo: quoted ?? null, notBefore: item.notBefore ?? null, lang: s.lang })
      event('done_spoken', item.threadId, { run: item.runId })
    } catch (error) {
      logger('warn', `notifier: no spoken answer: ${error?.message ?? error}`)
    }
  }

  /** The card as it goes out, from what is known now. Without `picture` its text says everything. */
  function finishItem(item, picture = true) {
    if (!item.compose) return
    const { msg, image } = item.compose(item.facts?.known, picture && cfg().imageCards)
    item.compose = null
    item.msg = quoting(msg, item.quoted)
    item.image = image && { ...image, caption: quoting(image.caption, item.quoted) }
  }

  function sendResult(item, loud, at) {
    if (!owner()) return
    const window = rateWindow(item.threadId, at)
    let dedupeKey = `done:${item.threadId}:${item.runId}`
    let notBefore = item.notBefore
    const cap = cfg().mode === 'always' ? T.rateCapAlways : T.rateCap
    if (window.length >= cap) {
      // Over the cap: keep only the newest result per thread and send it when the hour frees up.
      dedupeKey = `capped:${item.threadId}`
      notBefore = Math.max(notBefore ?? 0, window[0] + T.rateWindowMs)
      event('rate_capped', item.threadId, { run: item.runId })
    } else countSend(item.threadId, at)
    const job = { item, loud, dedupeKey, notBefore, heldUntil: null }
    waiting.delete(dedupeKey) // an older result under this key is replaced, its numbers are no longer wanted
    if (item.facts && !item.facts.settled) {
      job.heldUntil = Math.max(notBefore ?? 0, at + T.factsHoldMs)
      waiting.set(dedupeKey, job)
      queueResult(job, job.heldUntil)
      item.facts.done.then(() => settleResult(job))
    } else {
      finishItem(item)
      queueResult(job, notBefore)
      item.then?.()
    }
    if (loud) store.updateThreadLink(item.threadId, { last_loud_out_at: at })
  }

  function queueResult({ item, loud, dedupeKey, notBefore: due }, notBefore) {
    const o = owner()
    if (!o) return
    let row = outboxRow({ chatId: o.chat_id, kind: 'done', params: item.msg, record: { ...item.record, loud }, loud, priority: PRIORITY.done, dedupeKey, threadId: item.threadId, notBefore, topicId: item.link?.topic_id ?? null })
    if (item.image) row = photoRow(row, item.image)
    if (item.extra) row = { ...row, payload_json: { ...row.payload_json, ...item.extra } }
    put(row)
    // Only a grace delay is pulled forward on leaving; a capped row keeps waiting for its hour.
    if (due && due === item.notBefore) graceDone.set(dedupeKey, row)
    else graceDone.delete(dedupeKey)
  }

  /**
   * The numbers of a waiting result are in (or will not come): the finished card takes the place of its text. `picture`
   * false: right now and without one, because the PC is about to be gone.
   */
  function settleResult(job, { picture = true, keepGrace = true } = {}) {
    if (waiting.get(job.dedupeKey) !== job) return
    waiting.delete(job.dedupeKey)
    const { item } = job
    try {
      const at = now()
      const grace = job.notBefore !== null && job.notBefore === item.notBefore
      if (grace && !keepGrace) job.notBefore = null
      // A row already due may be in flight or sent; putting it again would send it twice.
      if (job.heldUntil > at) {
        finishItem(item, picture)
        queueResult(job, job.notBefore > at ? job.notBefore : null)
      }
      event('done_facts', item.threadId, { run: item.runId, waitedMs: item.facts.waitedMs, files: item.facts.known.files !== null, picture: Boolean(item.image) })
      item.then?.()
    } catch (err) {
      logger('error', `notifier: finishing a result failed, its text goes out: ${err?.message ?? err}`)
    }
  }

  /** What waits in memory goes into the queue now, as far as it is known: the PC sleeps or Void Code closes. */
  function flushResults(at, { keepGrace = false } = {}) {
    flushBatch(at, true)
    for (const job of [...waiting.values()]) {
      job.item.facts.stop()
      settleResult(job, { picture: false, keepGrace })
    }
  }

  function flushBatch(at, force = false) {
    if (!batch) return
    if (!force && at - batch.lastAt < T.batchSettleMs && at - batch.firstAt < T.batchWindowMs) return
    // The summary is the newest message: it waits until every card is ready to go before it.
    if (!force && batch.items.some(it => it.facts && !it.facts.settled)) return
    const { items } = batch
    batch = null
    if (force) {
      for (const it of items) {
        if (!it.facts || it.facts.settled) continue
        it.facts.stop()
        finishItem(it, false)
      }
    }
    const s = cfg()
    if (items.length === 1) {
      sendResult(items[0], finalLoud(true, s, items[0].link, at), at)
      return
    }
    // Each card silently (answers and buttons stay reachable), then one loud summary as the newest message.
    for (const it of items) sendResult(it, false, at)
    const o = owner()
    if (!o) return
    const loud = items.some(it => finalLoud(true, s, store.getThreadLink(it.threadId) ?? it.link, at))
    const msg = doneBatch({ lang: s.lang, items: items.map(it => ({ thread: threadRef(it.threadId, store.getThreadLink(it.threadId) ?? it.link), durationMs: it.durationMs ?? undefined })), loud })
    put(outboxRow({ chatId: o.chat_id, kind: 'info', params: msg, record: { kind: 'info', thread_id: null, request_id: null, excerpt: 'batch', loud }, loud, priority: PRIORITY.done, dedupeKey: `batch:${at}` }))
    event('done_batch', null, { count: items.length, loud })
  }

  // ---- quiet hours ----

  function recordQuietDone(threadId, durationMs) {
    const log = store.kvGet(QUIET_KEY, null) ?? { since: now(), seenAt: now(), done: [] }
    log.done = [...(log.done ?? []), { threadId, durationMs: Number.isFinite(durationMs) ? durationMs : null }].slice(-50)
    store.kvSet(QUIET_KEY, log)
  }

  function quietBoundary(at) {
    const s = cfg()
    const active = quietNow(s, at)
    const log = store.kvGet(QUIET_KEY, null)
    if (active) {
      if (!log) store.kvSet(QUIET_KEY, { since: at, seenAt: at, done: [] })
      else if (at - Number(log.seenAt ?? 0) >= T.quietSeenEveryMs) store.kvSet(QUIET_KEY, { ...log, seenAt: at })
      return
    }
    if (!log) return
    store.kvDelete(QUIET_KEY)
    // The period ended while we were not running: a summary hours later would be stale.
    if (at - Number(log.seenAt ?? log.since ?? 0) > T.morningMaxDelayMs) return
    const o = owner()
    if (!o) return
    if (s.mode === 'away' && presence(at) === 'here') return // at the PC: nothing goes to the phone
    const open = []
    for (const r of store.listOpenRequests({ states: ['created', 'queued', 'open'] })) {
      const cls = classOf(r)
      if (!['question', 'approval', 'plan'].includes(cls)) continue
      const link = linkFor(r.thread_id)
      if (s.mode === 'followed' && !link?.follow) continue
      open.push({ thread: threadRef(r.thread_id, link), kind: cls })
    }
    const done = (log.done ?? []).map(d => ({ thread: threadRef(d.threadId, linkFor(d.threadId)), durationMs: d.durationMs ?? undefined }))
    if (!open.length && !done.length) return
    const loud = finalLoud(true, s, null, at)
    put(outboxRow({ chatId: o.chat_id, kind: 'info', params: morningSummary({ lang: s.lang, open, done, loud }), record: { kind: 'info', thread_id: null, request_id: null, excerpt: 'morning', loud }, loud, priority: PRIORITY.done, dedupeKey: 'morning' }))
    event('morning_summary', null, { open: open.length, done: done.length })
  }

  // ---- nudges (K20) ----

  function nudges(at) {
    const o = owner()
    if (!o) return
    const s = cfg()
    if (quietNow(s, at)) return
    const away = presence(at) === 'away'
    for (const r of store.listOpenRequests({ states: ['open'] })) {
      if (!r.blocking || Number(r.reminder_count) > 0 || !r.card_message_id) continue
      const cls = classOf(r)
      if (cls === 'soft' || cls === 'plan') continue
      const sentAt = store.getSent(o.chat_id, r.card_message_id)?.created_at ?? r.created_at
      if (at - sentAt < T.nudgeAfterMs) continue
      const link = store.getThreadLink(r.thread_id)
      if (!link || mutedNow(s, link, at)) continue
      // A thread the user talks to over Telegram is nudged there too while the PC still counts the user as here.
      if (!away && !onTelegram({ link, info: watcher?.thread?.(r.thread_id) ?? null, involvedSlackMs: T.involvedSlackMs })) continue
      if (s.mode === 'followed' && !link.follow) continue
      const msg = reminderCard({ lang: s.lang, thread: threadRef(r.thread_id, link), what: cls === 'secret' ? 'secret' : cls, loud: true })
      put(outboxRow({
        chatId: o.chat_id,
        kind: 'nudge',
        params: { ...msg, reply_parameters: { message_id: r.card_message_id, allow_sending_without_reply: true } },
        record: { kind: 'info', thread_id: r.thread_id, request_id: r.id, excerpt: 'nudge', loud: true },
        loud: true,
        priority: PRIORITY.card,
        dedupeKey: `nudge:${r.id}`,
        threadId: r.thread_id,
        requestId: r.id,
        topicId: link.topic_id,
      }))
      req.update(r.id, { reminder_count: Number(r.reminder_count ?? 0) + 1 })
      store.updateThreadLink(r.thread_id, { last_loud_out_at: at })
      event('nudge', r.thread_id, { request: r.id })
    }
  }

  // ---- public ----

  const api = {
    /** The requests module this notifier writes through (shared with the responder). */
    requests: req,

    /** Feeds one watcher event. Never throws: a bug here must not stop the watcher's other listeners. */
    handleEvent(e) {
      try {
        if (['user.message', 'run.started', 'thread.archived', 'thread.removed'].includes(e?.type)) dropGaveUp(e.threadId)
        switch (e?.type) {
          case 'run.finished':
            handleFinish(e)
            break
          case 'thread.renamed': {
            const link = store.getThreadLink(e.threadId)
            if (link && e.to) store.updateThreadLink(e.threadId, { title_cache: String(e.to) })
            break
          }
          case 'thread.removed':
            for (const eff of req.apply(e)) applyEffect(eff)
            store.releaseThread(e.threadId)
            break
          default:
            for (const eff of req.apply(e)) applyEffect(eff)
        }
      } catch (err) {
        logger('error', `notifier: ${e?.type} failed: ${err?.stack ?? err}`)
      }
    },

    /**
     * A report from presence.cjs: { idleSec, state, locked, suspended, ts } every 5 s, or { event:
     * 'suspend'|'resume'|'lock'|'unlock'|'quit'|'session-end' }.
     */
    reportPresence(report) {
      const at = now()
      const r = report && typeof report === 'object' ? report : {}
      if (typeof r.event === 'string') {
        switch (r.event) {
          case 'suspend':
            pres.suspended = true
            break
          case 'resume':
            pres.suspended = false
            break
          case 'lock':
            pres.locked = true
            break
          case 'unlock':
            pres.locked = false
            pres.reportIdleMs = 0 // unlocking is activity
            break
          case 'quit':
          case 'session-end':
            pres.gone = true
            break
          default:
            break
        }
        // The PC sleeps or Void Code closes: the service's last send before going offline can still take it.
        if (['suspend', 'quit', 'session-end'].includes(r.event)) api.flush()
        if (!pres.gone) pres.lastReportAt = at
      } else {
        const idle = Number.isFinite(Number(r.idleMs)) ? Number(r.idleMs) : Number(r.idleSec) * SECOND
        pres.reportIdleMs = Number.isFinite(idle) && idle >= 0 ? idle : 0
        pres.locked = r.locked === true || r.state === 'locked'
        pres.suspended = r.suspended === true
        pres.gone = false
        pres.lastReportAt = at
      }
      try {
        checkTransition(at)
      } catch (err) {
        logger('error', `notifier: presence change failed: ${err?.message ?? err}`)
      }
    },

    /** @returns {{ state: 'here'|'away'|'unknown', reason: string }} */
    presence(at = now()) {
      return presenceState(pres, at, T, startedAt)
    },

    /** Whether results are not ready to go yet (a batch, numbers being read): the service keeps the PC awake for them. */
    pending() {
      return batch !== null || waiting.size > 0
    },

    /** The PC sleeps, Void Code closes or the bot is switched off: every result goes into the outbox as it is now. */
    flush() {
      try {
        flushResults(now())
      } catch (err) {
        logger('error', `notifier: results before going offline failed: ${err?.message ?? err}`)
      }
    },

    /**
     * The settings changed (panel or command). Requests held under the old mode are looked at again: switching
     * from "Wenn ich nicht am PC bin" to "Immer" sends a question that was waiting for the user to leave.
     */
    settingsChanged() {
      try {
        for (const r of store.listOpenRequests({ states: ['created'] })) considerCard(r)
      } catch (err) {
        logger('error', `notifier: settings change failed: ${err?.message ?? err}`)
      }
    },

    /** Whether quiet hours are on now (for /status and the overview). */
    quietNow(at = now()) {
      return quietNow(cfg(), at)
    },

    /** The outbox delivered a 'card' row. */
    onCardSent(requestId, messageId) {
      try {
        const res = req.cardSent(requestId, messageId)
        if (res.effect) applyEffect(res.effect)
        return res
      } catch (err) {
        logger('error', `notifier: card sent bookkeeping failed: ${err?.message ?? err}`)
        return null
      }
    },

    /** A card arrived that shows what its request asked for before (lib/asked.mjs cardArrived): bring it up to date. */
    refreshCard(requestId) {
      try {
        const r = store.getRequest(requestId)
        if (r?.state === 'open' && r.card_message_id) refreshCard(r, details.get(r.id) ?? null)
      } catch (err) {
        logger('error', `notifier: updating a card failed: ${err?.message ?? err}`)
      }
    },

    /** The outbox gave up on a 'card' row (final) or will not send it now (not final). */
    onCardFailed(requestId, { final = true } = {}) {
      try {
        return req.cardFailed(requestId, { final })
      } catch (err) {
        logger('error', `notifier: card failure bookkeeping failed: ${err?.message ?? err}`)
        return null
      }
    },

    /** Applies effects returned by the requests module elsewhere (the responder's resolve/closedElsewhere). */
    applyEffects(effects) {
      for (const eff of Array.isArray(effects) ? effects : effects ? [effects] : []) {
        try {
          applyEffect(eff)
        } catch (err) {
          logger('error', `notifier: effect failed: ${err?.message ?? err}`)
        }
      }
    },

    /** The outbox sent or gave up on a row of a live card. @returns {boolean} whether it was one */
    onLiveSent(row, info) {
      try {
        return live.onSent(row, info)
      } catch (err) {
        logger('error', `notifier: live card bookkeeping failed: ${err?.message ?? err}`)
        return false
      }
    },
    onLiveFailed(row) {
      try {
        return live.onFailed(row)
      } catch {
        return false
      }
    },
    /** Live cards right now (tests, diagnostics). */
    liveCards: () => live.cards(),

    /** Time-driven work: presence changes, batches, nudges, quiet-hours end, expiry. Called by the timer. */
    tick() {
      const at = now()
      for (const [name, fn] of [
        ['presence', () => checkTransition(at)],
        ['batch', () => flushBatch(at)],
        ['grace', () => graceDone.forEach((row, key) => !(row.not_before > at) && graceDone.delete(key))],
        ['nudges', () => nudges(at)],
        ['quiet', () => quietBoundary(at)],
        ['sweep', () => req.sweep(at).forEach(applyEffect)],
        ['live', () => live.update(at)],
      ]) {
        try {
          fn()
        } catch (err) {
          logger('error', `notifier: tick ${name} failed: ${err?.message ?? err}`)
        }
      }
    },

    start() {
      if (running) return
      running = true
      try {
        live.start()
      } catch {}
      const loop = () => {
        if (!running) return
        api.tick()
        timer = clock.setTimeout(loop, T.tickMs)
        timer?.unref?.()
      }
      timer = clock.setTimeout(loop, T.tickMs)
      timer?.unref?.()
    },

    /** Stops the timer. What still waits is sent now rather than lost. */
    stop() {
      running = false
      if (timer) clock.clearTimeout(timer)
      timer = null
      try {
        flushResults(now(), { keepGrace: true })
      } catch (err) {
        logger('error', `notifier: final results failed: ${err?.message ?? err}`)
      }
    },
  }
  return api
}

