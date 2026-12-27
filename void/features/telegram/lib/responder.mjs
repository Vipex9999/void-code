// Telegram → T3: carries out what the router decided (plan 5.5, 5.7, 5.11; spec decision 1).
//
// router.mjs is pure and only says "this text answers request R" or "this goes to thread T after 5 s". This module
// does it: it answers approvals and questions, accepts or revises plans, sends messages into threads, stops runs,
// keeps the 5 s holds, the picker and the "closed elsewhere" asks in pending_input, and tells the user what
// happened through the outbox (receipts, card edits to "✓ Beantwortet", toasts).
//
// Rules this file keeps, whatever path a message takes:
//   * Every T3 command has a commandId derived from Telegram ids (update_id, callback_query.id, pending_input id).
//     T3 replays the first receipt for a known commandId, so a replayed update or a retry never acts twice. A
//     command T3 REJECTED is remembered by T3 as rejected, so a deliberate second attempt gets a new suffix.
//   * A request that closed while the user was typing or during the 5 s hold is never answered: the user is asked
//     first (plan 5.2 fixed rule). The same holds for answers that T3 refuses because the PC was faster.
//   * A yes counts only for what the answered card showed (lib/asked.mjs). When the request changed since, nothing is
//     allowed and the user gets the card as it is now. Declining and stopping always work.
//   * "First answer wins": a request is claimed (open → claiming, compare-and-set) before it is answered.
//   * A running thread gets the message steered in only when its provider can steer a live turn; otherwise it is
//     queued (K13). T3's own "steer" would interrupt and restart providers that cannot steer (ACP), which is not
//     what a phone message during a run should do.
//   * Nothing from Telegram is ever an instruction to Void Code itself: text goes to one thread or one request.
//
// Outbox contract (the outbox module sends what is queued here; see storeOutbox below): payload_json is
//   { method, params, file?, record?, link? }
// where `params` lacks chat_id/message_thread_id (the outbox adds them from the row), `record` is the sent_msg row to
// write for the resulting message id(s) ({kind, thread_id, request_id, excerpt, loud}) and `link` names a column that
// must receive the new message id ({table: 'pending_input'|'request', id, field}). Edits use editMessageText and
// treat "message is not modified" as success.
import { routeToThread, pendingStep, HOLD_MS, CAPTURE_TTL_MS, PARK_TTL_MS, PARK_NUDGE_MS, UNDO_WINDOW_MS, PICKER_PAGE_SIZE, requestClass } from './router.mjs'
import {
  questionCard, approvalCard, planCard, approvalDetails, closedCard, receiptPending, receiptDecision, receiptDelivered,
  receiptSure, receiptFinal, picker as pickerCard, closedElsewhereAsk, forceReplyPrompt, editedNotice, notice, secretNotice,
  fullAnswer, parseQuestionChoice, encodeCallback, escapeHtml, threadLabel, excerpt as makeExcerpt, formatDuration, CB, TEXT_LIMIT,
} from './render.mjs'
import { t, resolveLang, format, quote } from './texts.mjs'
import { commands as t3commands, telegramCommandId, respondFailureReason } from './t3client.mjs'
import { PRIORITY, REQUEST_STATES } from './store.mjs'
import { createRequests, CLOSABLE_STATES } from './requests.mjs'
import { shownAnswer } from './redact.mjs'
import { storeCardInputs } from './notifier.mjs'
import { askedOf, answersWith, hasChanged, isOlder, noteEarlierEdits, readStamp, stampCard } from './asked.mjs'


// ---- small texts this module needs that texts.mjs does not have yet ------------------------------------------------
// Kept here (de + en, same rules as texts.mjs) so the module is complete; they belong in texts.mjs eventually.

export const RESPONDER_TEXTS = Object.freeze({
  de: Object.freeze({
    'x.answeredTg': '{who}: schon beantwortet{detail}.',
    'x.archived': '{who} ist archiviert.',
    'x.archivedAsk': 'Wiederherstellen und deine Nachricht senden?',
    'x.approvalPending': '{who} wartet auf deine Freigabe. Was soll mit deiner Nachricht passieren?',
    'b.restoreSend': 'Zurückholen + los',
    'b.sendAfter': 'Danach senden',
    'toast.done': 'Erledigt.',
    'toast.stale': 'Diese Karte ist nicht mehr aktuell.',
    'x.changed': 'Nichts freigegeben: Die Anfrage hat sich geändert. Lies sie bitte noch einmal.',
    'x.changedAnswer': 'Nichts gesendet: Die Frage hat sich geändert. Lies sie bitte noch einmal.',
    'toast.closed': 'Schon erledigt.',
    'toast.tooLate': 'Zu spät – der Agent hat die Nachricht schon.',
    'toast.minSelect': 'Bitte mindestens {n} auswählen.',
    'toast.noNote': 'Eine Notiz geht hier nicht – bitte am PC entscheiden.',
    'toast.atPc': 'Bitte am PC entscheiden.',
    'toast.offline': 'Der PC ist gerade nicht erreichbar. Versuch es gleich noch einmal.',
    'toast.notPhase1': 'Das kommt mit einem späteren Update.',
    'm.emptyAfterTag': 'Nach dem Kürzel fehlt der Text.',
    'ag.forwarded': '[Weitergeleitet von {from}]',
    'ag.quote': '[Bezug: „{quote}“]',
  }),
  en: Object.freeze({
    'x.answeredTg': '{who}: already answered{detail}.',
    'x.archived': '{who} is archived.',
    'x.archivedAsk': 'Restore it and send your message?',
    'x.approvalPending': '{who} is waiting for your approval. What should happen to your message?',
    'b.restoreSend': 'Restore + send',
    'b.sendAfter': 'Send afterwards',
    'toast.done': 'Done.',
    'toast.stale': 'This card is out of date.',
    'x.changed': 'Nothing was allowed: the request has changed. Please read it again.',
    'x.changedAnswer': 'Nothing was sent: the question has changed. Please read it again.',
    'toast.closed': 'Already done.',
    'toast.tooLate': 'Too late – the agent already has the message.',
    'toast.minSelect': 'Please pick at least {n}.',
    'toast.noNote': 'A note is not possible here – please decide on the PC.',
    'toast.atPc': 'Please decide on the PC.',
    'toast.offline': 'The PC cannot be reached right now. Try again in a moment.',
    'toast.notPhase1': 'That comes with a later update.',
    'm.emptyAfterTag': 'The text after the tag is missing.',
    'ag.forwarded': '[Forwarded from {from}]',
    'ag.quote': '[Referring to: “{quote}”]',
  }),
})

/** A responder text as plain string. */
export function rt(lang, key, params) {
  const table = RESPONDER_TEXTS[resolveLang(lang)]
  if (!Object.hasOwn(table, key)) throw new Error(`responder texts: unknown key "${key}"`)
  return format(table[key], params)
}

// ---- constants ---------------------------------------------------------------------------------------------------

/** Asks (closed elsewhere, archived, approval pending, edited, stop picker) stay answerable this long. */
export const ASK_TTL_MS = 24 * 3_600_000
/** A hold that is overdue by more than this (Void Code was down) is not sent on its own: it goes to the picker. */
export const HOLD_LATE_MS = 2 * 60_000
/** Reactions instead of receipts: the message waits in the queue (👀) or the agent works on it (👨‍💻). */
export const REACT_QUEUED = '👀'
export const REACT_WORKING = '👨‍💻'
/** At most this many of a bundle's messages get a reaction (each is one call). */
const REACT_MAX = 5

/** sendMessage params of a rendered receipt (for a reaction's fallback). */
const receiptParams = msg => ({
  text: msg.text, parse_mode: msg.parse_mode ?? 'HTML', disable_notification: true,
  ...(msg.reply_markup ? { reply_markup: msg.reply_markup } : {}),
})

/** How often tick() runs when start() keeps its own timer (nudges, expiry, missed holds). */
export const TICK_MS = 30_000
/** "Gesperrt" is answered at most this often, so a locked bot does not chatter back. */
export const LOCKED_NOTICE_MS = 60_000

const LIVE_RUN = new Set(['preparing', 'starting', 'running', 'waiting'])
const OPEN_STATES = REQUEST_STATES.open
/** A changed card that went out less than this ago may still show its old buttons for a moment. */
const EDIT_SHOWS_MS = 10_000
const TRANSIENT = new Set(['offline', 'disconnected', 'timeout', 'stopped', 'no-access', 'defect', 'interrupted', 'protocol', 'cli'])

const noop = () => {}
const realClock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: id => clearTimeout(id) }

function makeLog(log) {
  if (typeof log === 'function') return (level, message, extra) => { try { log(level, message, extra) } catch {} }
  if (log && typeof log === 'object') return (level, message, extra) => { try { (log[level] ?? log.info ?? noop).call(log, message, extra) } catch {} }
  return noop
}

function parseJson(value, fallback) {
  if (value == null) return fallback
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return fallback }
}

// ---- pure helpers (exported for the service and tests) -------------------------------------------------------------

/**
 * pending_input rows keep the router's extra fields (hold_mode, mode, message_ids, restarted, nudged) and this
 * module's data in candidates_json. The router expects them flat, its own active state names, and a string id (it
 * compares the id with the callback cardId, which is a string; request ids stay numbers because the router only
 * looks them up). This turns a store row into what RouterSnapshot.pendingInputs wants.
 * @param {object} row store pending_input row
 */
export function toRouterPending(row) {
  if (!row) return row
  const data = parseJson(row.candidates_json, {}) ?? {}
  const active = { hold: 'holding', parked: 'parked', capture: 'armed' }[row.kind]
  return {
    ...row,
    id: String(row.id),
    state: row.state === 'active' ? active : row.state,
    hold_mode: data.hold_mode,
    mode: data.mode,
    message_ids: data.message_ids ?? [],
    restarted: !!data.restarted,
    nudged: !!data.nudged,
    candidates_json: data.candidates ?? null,
  }
}

/**
 * The store's request states (requests.mjs vocabulary: 'done' + resolved_by 'pc'|'telegram') in the router's words
 * ('resolved' + 'desktop'|'telegram'). The id stays a number: sent_msg.request_id and lastLoud.request_id are
 * numbers and the router compares them with ===.
 * @param {object} row store request row
 */
export function toRouterRequest(row) {
  if (!row) return row
  const resolvedBy = row.resolved_by === 'pc' ? 'desktop' : row.resolved_by
  return { ...row, state: row.state === 'done' ? 'resolved' : row.state, resolved_by: resolvedBy }
}

/**
 * K13 for a running thread, from getThreadProjection(['runs','providerThreads','providerSessions','providerTurns']):
 * no active run → 'start'; the provider can steer a live turn (capabilities.turns.supportsActiveSteering) → 'steer';
 * otherwise 'queue'. When the projection lacks the provider slices, the router's hint (watcher can_steer) decides.
 * Mirrors T3's CommandPolicy.resolveDeliveryIntent / threadWorkflows.deriveThreadQueueWorkflowState.
 * @param {any} projection
 * @param {'start'|'steer'|'queue'} [hint]
 * @returns {'start'|'steer'|'queue'}
 */
export function chooseDelivery(projection, hint = 'start') {
  const runs = Array.isArray(projection?.runs) ? projection.runs : null
  if (!runs) return hint === 'steer' || hint === 'queue' ? hint : 'start'
  const active = runs.findLast(r => LIVE_RUN.has(r?.status))
  if (!active) return 'start'
  const turns = providerTurnCapabilities(projection, active)
  if (turns) return turns.supportsActiveSteering === true ? 'steer' : 'queue'
  return hint === 'steer' ? 'steer' : 'queue'
}

function providerTurnCapabilities(projection, run) {
  const threads = Array.isArray(projection?.providerThreads) ? projection.providerThreads : []
  const sessions = Array.isArray(projection?.providerSessions) ? projection.providerSessions : []
  const pt = threads.find(p => p?.id === run.providerThreadId)
  const sid = pt?.providerSessionId ?? null
  const session = sid != null ? sessions.find(s => s?.id === sid) : sessions.at(-1)
  return session?.capabilities?.turns ?? null
}

/**
 * Several messages of one bundle (hold or picker) become one piece of content: texts joined by a blank line,
 * media in order. Forwarded/quote markers are kept per message by composeAgentText, so this keeps the list too.
 * @param {any[]} contents router Content objects
 */
export function mergeContents(contents) {
  const list = (contents ?? []).filter(Boolean)
  if (!list.length) return { messageId: 0, date: 0, topicId: null, kind: 'empty', text: '', authored: true, media: [], voice: false, forwarded: null, quote: null, mediaGroupId: null, parts: [] }
  const first = list[0]
  return {
    ...first,
    kind: list.some(c => c.media?.length) ? 'media' : list.every(c => c.kind === 'text') ? 'text' : first.kind,
    text: list.map(c => c.text ?? '').filter(s => s.trim()).join('\n\n'),
    authored: list.every(c => c.authored !== false),
    media: list.flatMap(c => c.media ?? []),
    voice: list.some(c => c.voice),
    forwarded: list.find(c => c.forwarded)?.forwarded ?? null,
    quote: list.find(c => c.quote)?.quote ?? null,
    parts: list,
  }
}

/**
 * The text a thread gets for user content (plan 5.7, 7.3): the Telegram hint, forwarded messages framed as data,
 * a quoted part as reference, the text, and one line per saved file.
 * @param {{ lang?: string, contents: any[], files?: Array<Array<{type:string, path?:string, duration?:number, error?:string}>>, hint?: boolean }} o
 *   files[i] are the saved media of contents[i], in order
 */
export function composeAgentText({ lang, contents, files = [], hint = true }) {
  const blocks = []
  ;(contents ?? []).forEach((c, i) => {
    const lines = []
    if (c.forwarded) lines.push(rt(lang, 'ag.forwarded', { from: String(c.forwarded.from ?? '?').slice(0, 64) }))
    if (c.quote) lines.push(rt(lang, 'ag.quote', { quote: String(c.quote).replace(/\s+/g, ' ').slice(0, 200) }))
    // A transcribed voice note (7.1): what was said, marked as spoken, and the audio for reference.
    const said = typeof c.transcript === 'string' ? c.transcript.trim() : ''
    if (said) lines.push(t(lang, 'ag.voiceText', { text: said }))
    if (c.text && c.text.trim() && c.text.trim() !== said) lines.push(c.text)
    for (const f of files[i] ?? []) {
      if (!f?.path) continue
      if (f.type === 'photo') lines.push(t(lang, 'ag.photo', { path: f.path }))
      else if (f.type === 'voice' && said) lines.push(t(lang, 'ag.voiceAudio', { path: f.path }))
      else if (f.type === 'voice') lines.push(t(lang, 'ag.voice', { path: f.path, duration: formatDuration((Number(f.duration) || 0) * 1000, lang) }))
      else lines.push(t(lang, 'ag.file', { path: f.path }))
    }
    if (lines.length) blocks.push(lines.join('\n'))
  })
  const body = blocks.join('\n\n')
  if (!body) return ''
  return hint ? `${t(lang, 'ag.hint')}\n${body}` : body
}

/**
 * T3's answers object for a user_input request (client-runtime pendingUserInput.ts): keyed by question id, an option
 * answers with option.value ?? option.label, multi-select with string[], free text with the text. A step without an
 * answer is left out (T3 accepts that for optional questions and names the missing one otherwise).
 * @param {any[]} questions steps_json
 * @param {Array<{option?:number, options?:number[], text?:string}|null|undefined>} steps answers by step (0-based option indexes)
 */
export function buildAnswers(questions, steps) {
  const out = {}
  ;(questions ?? []).forEach((q, i) => {
    const a = steps?.[i]
    if (!a) return
    const key = q?.id != null && String(q.id) ? String(q.id) : String(i)
    const opts = Array.isArray(q?.options) ? q.options : []
    const val = o => String(o?.value ?? o?.label ?? '')
    if (typeof a.text === 'string') out[key] = a.text
    else if (Array.isArray(a.options)) out[key] = a.options.map(n => opts[n]).filter(Boolean).map(val)
    else if (Number.isInteger(a.option) && opts[a.option]) out[key] = q?.multiSelect ? [val(opts[a.option])] : val(opts[a.option])
  })
  return out
}

/** The labels of an answer, for the closed card ("✓ Beantwortet: „…“"). */
export function answerLabels(questions, steps) {
  const labels = []
  ;(questions ?? []).forEach((q, i) => {
    const a = steps?.[i]
    if (!a) return
    const opts = Array.isArray(q?.options) ? q.options : []
    const label = o => String(o?.label ?? o?.value ?? '')
    if (typeof a.text === 'string') labels.push(a.text)
    else if (Array.isArray(a.options)) labels.push(a.options.map(n => opts[n]).filter(Boolean).map(label).join(', '))
    else if (Number.isInteger(a.option) && opts[a.option]) labels.push(label(opts[a.option]))
  })
  return labels.filter(Boolean)
}

/** A thread_link row as render's ThreadRef. */
export function threadRef(link, threadId) {
  if (!link) return { title: '', handle: '', provider: '', project: '', topicId: null, threadId }
  return {
    provider: link.provider ?? '',
    project: link.project_name ?? link.project_title ?? '',
    title: link.title_cache ?? '',
    handle: link.handle ?? '',
    topicId: link.topic_id ?? null,
    threadId: link.thread_id ?? threadId,
  }
}

// ---- outbox adapter ----------------------------------------------------------------------------------------------

/**
 * @typedef {object} OutItem
 * @property {number} chatId
 * @property {number|null} [topicId]
 * @property {string} kind               outbox.kind: 'receipt'|'card'|'edit'|'callback'|'info'|'force_reply'|'picker'
 * @property {number} [priority]         store PRIORITY
 * @property {boolean} [loud]
 * @property {string} method             Bot API method
 * @property {object} params             without chat_id (and message_thread_id)
 * @property {object} [file]             render's Send.file (sendDocument)
 * @property {string|null} [dedupeKey]
 * @property {string|null} [threadId]
 * @property {number|null} [requestId]
 * @property {{kind:string, thread_id?:string|null, request_id?:number|null, excerpt?:string|null, loud?:boolean}|null} [record]
 * @property {{table:'pending_input'|'request', id:number, field:string}|null} [link]
 * @property {string|null} [asked]  what a request card asks for (lib/asked.mjs)
 */

/**
 * Fallback without a running outbox object: writes rows straight into the store's outbox table in the payload
 * shape lib/outbox.mjs reads ({method, params, file?, record?}). The outbox only notices them on its next look
 * (kick() or its safety wake), so the service should pass outboxSink(outbox) instead.
 */
export function storeOutbox(store) {
  return {
    /** @param {OutItem} item */
    enqueue(item) {
      const payload = { method: item.method, params: item.params }
      if (item.file) payload.file = item.file
      if (item.image) payload.image = item.image
      if (item.fallback) payload.fallback = item.fallback
      if (item.asked) payload.asked = item.asked
      if (item.record) payload.record = { kind: item.record.kind, ...(item.record.excerpt != null ? { excerpt: item.record.excerpt } : {}) }
      return store.enqueue({
        chat_id: item.chatId,
        topic_id: item.topicId ?? null,
        kind: item.kind,
        priority: item.priority ?? PRIORITY.info,
        loud: !!item.loud,
        dedupe_key: item.link ? linkKey(item.link) : item.dedupeKey ?? null,
        thread_id: item.threadId ?? item.record?.thread_id ?? null,
        request_id: item.requestId ?? item.record?.request_id ?? null,
        payload_json: payload,
      })
    },
  }
}

/** Outbox kinds lib/outbox.mjs knows (OUTBOX_KINDS); anything else is sent as 'info'. */
const OUTBOX_KIND_NAMES = new Set(['callback', 'card', 'final', 'picker', 'force_reply', 'receipt', 'echo', 'done', 'info', 'overview', 'reaction', 'live', 'pin'])
const LINK_FIELDS = { request: new Set(['card_message_id']), pending_input: new Set(['receipt_mid', 'picker_mid', 'force_reply_mid']) }
// The link travels in the dedupe key because that column is stored with the row: a message sent after a restart
// still finds its request or pending row. It also does what a dedupe key should: a newer version of the same
// receipt/picker/card replaces one that is still queued.
const LINK_KEY_RE = /^ln:(request|pending_input):(\d{1,15}):([a-z_]+)(?:#\d+)?$/

/** @param {{table:string, id:number, field:string}} link */
export function linkKey(link) {
  if (!LINK_FIELDS[link?.table]?.has(link.field) || !Number.isSafeInteger(Number(link.id))) throw new TypeError(`telegram: bad sent link ${JSON.stringify(link)}`)
  return `ln:${link.table}:${Number(link.id)}:${link.field}`
}

/**
 * The responder's items in the shape lib/outbox.mjs takes (OutboxEntry). Wire it as
 * `createResponder({ outbox: outboxSink(outbox) })` and pass `hooks.onSent: (row, info) => applySentLink(store, row, info)`
 * to createOutbox, so card/receipt/picker message ids reach the rows that point at them.
 * @param {{ enqueue(entry: object): any }} outbox  the object createOutbox returns
 */
export function outboxSink(outbox) {
  return {
    /** @param {OutItem} item */
    enqueue(item) {
      const payload = {
        method: item.method, params: item.params, ...(item.file ? { file: item.file } : {}),
        ...(item.image ? { image: item.image } : {}), ...(item.fallback ? { fallback: item.fallback } : {}),
      }
      const rec = item.record
      return outbox.enqueue({
        chatId: item.chatId,
        kind: OUTBOX_KIND_NAMES.has(item.kind) ? item.kind : 'info',
        payload,
        topicId: item.topicId ?? null,
        ...(item.priority != null ? { priority: item.priority } : {}),
        ...(item.loud != null ? { loud: !!item.loud } : {}),
        dedupeKey: item.link ? linkKey(item.link) : item.dedupeKey ?? undefined,
        threadId: item.threadId ?? rec?.thread_id ?? undefined,
        requestId: item.requestId ?? rec?.request_id ?? undefined,
        ...(item.asked ? { asked: item.asked } : {}),
        // Without a record the outbox records sends by their kind and leaves edits alone, which is what we want.
        ...(rec ? { record: { kind: rec.kind, ...(rec.excerpt != null ? { excerpt: rec.excerpt } : {}) } } : {}),
      })
    },
  }
}

/**
 * lib/outbox.mjs onSent hook: writes the id of a sent card/receipt/picker/ForceReply into the row it belongs to.
 * Edits keep their message id, so only sends count.
 * @param {ReturnType<import('./store.mjs').openStore>} store
 * @param {{dedupe_key?:string|null, payload_json?:{method?:string}}} row
 * @param {{messageIds?: number[]}} info
 * @returns {boolean} whether a link was written
 */
export function applySentLink(store, row, info) {
  const m = LINK_KEY_RE.exec(row?.dedupe_key ?? '')
  if (!m || !LINK_FIELDS[m[1]]?.has(m[3])) return false
  if (!/^send/.test(row.payload_json?.method ?? '')) return false
  const mid = (info?.messageIds ?? []).at(-1)
  if (!Number.isSafeInteger(mid)) return false
  if (m[1] === 'request') store.updateRequest(Number(m[2]), { [m[3]]: mid })
  else store.updatePendingInput(Number(m[2]), { [m[3]]: mid })
  return true
}

// ---- sending helpers (shared with commands.mjs) ---------------------------------------------------------------

/**
 * Small wrappers over the outbox: a message, an edit, the one answer every callback query needs. Nothing here
 * throws; a failed enqueue is logged (the user then sees nothing, which the next tap or message repairs).
 * @param {{ enqueue(item: OutItem): any }} outbox
 * @param {(level:string, message:string) => void} [say]
 */
export function createSender(outbox, say = noop) {
  function enqueue(item) {
    try {
      return outbox.enqueue(item)
    } catch (error) {
      say('error', `telegram: could not queue ${item.method}: ${error?.message ?? error}`)
      return null
    }
  }

  function sendMsg(chatId, msg, { kind = 'info', priority = PRIORITY.info, replyTo = null, threadId = null, requestId = null, record = null, link = null, dedupeKey = null, topicId = null, asked = null } = {}) {
    const params = { text: msg.text, parse_mode: msg.parse_mode ?? 'HTML', disable_notification: msg.disable_notification !== false }
    if (msg.reply_markup) params.reply_markup = msg.reply_markup
    if (replyTo) params.reply_parameters = { message_id: replyTo, allow_sending_without_reply: true }
    return enqueue({ chatId, topicId, kind, priority, loud: !params.disable_notification, method: 'sendMessage', params, dedupeKey, threadId, requestId, record, link, ...(asked ? { asked } : {}) })
  }

  function editMsg(chatId, messageId, msg, { kind = 'edit', priority = PRIORITY.receipt, threadId = null, requestId = null } = {}) {
    // Without reply_markup Telegram removes the buttons, which is what a closed card or receipt wants.
    const params = { message_id: messageId, text: msg.text, parse_mode: msg.parse_mode ?? 'HTML' }
    if (msg.reply_markup) params.reply_markup = msg.reply_markup
    // Same key for every edit of one message: a newer text replaces an older one still waiting in the queue.
    return enqueue({ chatId, kind, priority, method: 'editMessageText', params, dedupeKey: `edit:${chatId}:${messageId}`, threadId, requestId })
  }

  /** Each callback query gets exactly one answer (Telegram shows a spinner until then). */
  function toast(ctx, text = null, { alert = false } = {}) {
    if (!ctx?.callbackId || ctx.answered) return
    ctx.answered = true
    const params = { callback_query_id: ctx.callbackId }
    if (text) params.text = String(text).slice(0, 190)
    if (alert) params.show_alert = true
    enqueue({ chatId: ctx.chatId, kind: 'callback', priority: PRIORITY.callback, method: 'answerCallbackQuery', params, dedupeKey: `cbq:${ctx.callbackId}` })
  }

  return { enqueue, sendMsg, editMsg, toast }
}

// ---- the context of one Telegram update --------------------------------------------------------------------------

/**
 * @typedef {object} Ctx
 * @property {any} update
 * @property {number|null} updateId
 * @property {number} chatId
 * @property {number|null} messageId   the user's message (reply target for receipts)
 * @property {string|null} callbackId
 * @property {number|null} cardMid     the message a button sits on
 * @property {string|null} data        raw callback_data
 * @property {boolean} answered        the callback query got its answer
 */

/** @returns {Ctx} */
export function contextOf(update, fallbackChatId = null) {
  const cb = update?.callback_query
  if (cb) {
    return {
      update,
      updateId: update.update_id ?? null,
      chatId: cb.message?.chat?.id ?? fallbackChatId,
      messageId: null,
      callbackId: cb.id ?? null,
      cardMid: cb.message?.message_id ?? null,
      data: typeof cb.data === 'string' ? cb.data : null,
      answered: false,
    }
  }
  const msg = update?.message ?? update?.edited_message ?? null
  return {
    update,
    updateId: update?.update_id ?? null,
    chatId: msg?.chat?.id ?? fallbackChatId,
    messageId: msg?.message_id ?? null,
    callbackId: null,
    cardMid: null,
    data: null,
    answered: false,
  }
}

// ---- the responder -----------------------------------------------------------------------------------------------

/**
 * @param {object} deps
 * @param {any} deps.store                 lib/store.mjs instance
 * @param {{ dispatch(cmd:object, opts?:object): Promise<{sequence:number}>, getThreadProjection?(id:string, fields?:string[]): Promise<any>, state?: string }} deps.t3
 * @param {{ enqueue(item: OutItem): any }} [deps.outbox]   outboxSink(createOutbox(...)); default: storeOutbox(store)
 * @param {{ now(): number, setTimeout: Function, clearTimeout: Function }} [deps.clock]
 * @param {Function|object} [deps.log]
 * @param {string|(() => string)} [deps.lang]               bot language ('de'|'en'); default de
 * @param {() => number|null} [deps.botId]                  for commandIds; default store.getBot().bot_id
 * @param {() => any} [deps.getSnapshot]                    RouterSnapshot, needed after a picker pick
 * @param {(threadId: string) => ({status?:string, can_steer?:boolean, archived?:boolean, deleted?:boolean}|null)} [deps.live]
 * @param {{ save(content:any, ctx:{threadId:string|null}): Promise<Array<{type:string, path?:string, duration?:number, error?:string}>> }} [deps.media]
 * @param {{ handle(target:any, ctx:Ctx, extra?:object): Promise<any>, stop?(threadId:string, ctx:Ctx, base:string): Promise<any> }} [deps.commands]
 * @param {{ reshow?(request:any, o:object): any, details?(request:any, o:object): any }} [deps.cards]
 * @param {'flat'|'topic'} [deps.view]
 * @param {(threadId: string) => 'full'|'summary'|'hint'} [deps.detail]  how much of a thread's text may leave the PC
 * @param {(threadId: string) => boolean} [deps.fullAccess]  the thread runs in full-access mode
 * @param {string|(() => string|undefined)} [deps.timeZone]
 * @param {ReturnType<typeof createRequests>} [deps.requests]  the request lifecycle shared with the notifier
 */
export function createResponder(deps) {
  const { store, t3 } = deps
  if (!store || !t3) throw new TypeError('createResponder needs store and t3')
  const outbox = deps.outbox ?? storeOutbox(store)
  const clock = deps.clock ?? realClock
  const requests = deps.requests ?? createRequests({ store, clock, log: deps.log })
  const say = makeLog(deps.log)
  const view = deps.view ?? 'flat'
  // A getter, so a changed time zone (POST settings) needs no new responder.
  const zone = () => {
    try { return typeof deps.timeZone === 'function' ? deps.timeZone() ?? undefined : deps.timeZone } catch { return undefined }
  }
  const lang = () => resolveLang(typeof deps.lang === 'function' ? deps.lang() : deps.lang)
  const botKey = () => {
    let id = null
    try { id = typeof deps.botId === 'function' ? deps.botId() : (store.getBot()?.bot_id ?? null) } catch {}
    return String(id ?? 0)
  }
  const now = () => clock.now()
  const pinRequired = () => {
    try { return !!deps.pinRequired?.() } catch { return true }
  }
  const timers = new Map() // pending id -> timer
  let tickTimer = null
  let stopped = false
  let chain = Promise.resolve()

  /** Everything that touches pending/requests runs one at a time, so a timer and a tap cannot interleave. */
  function serial(fn) {
    const next = chain.then(fn, fn)
    chain = next.catch(() => {})
    return next
  }

  const cid = (source, id, part) => telegramCommandId(`${botKey()}.${source}`, id, part)
  const baseFor = ctx => (ctx.callbackId ? cid('cb', ctx.callbackId) : cid('u', ctx.updateId ?? 0))
  const linkOf = threadId => (threadId ? store.getThreadLink(threadId) : null)
  const refOf = threadId => threadRef(linkOf(threadId), threadId)
  const liveOf = threadId => {
    try { return deps.live?.(threadId) ?? null } catch { return null }
  }
  const event = (action, threadId, detail) => {
    try { store.logEvent({ action, actor: 'telegram', channel: 'telegram', thread_id: threadId ?? null, detail: detail ?? null }) } catch {}
  }

  // ---- sending ----

  const { enqueue, sendMsg, editMsg, toast } = createSender(outbox, say)

  /** A receipt that lives in a pending row: edit it when it was sent, else replace the queued send. */
  function receiptFor(pending, msg, { field, replyTo = null } = {}) {
    const chatId = pending.chat_id
    // picker_mid first: a nudge or an ask sends a newer message than the hold's receipt.
    const mid = pending.picker_mid ?? pending.receipt_mid
    if (mid) return editMsg(chatId, mid, msg, { threadId: pending.target_thread })
    // Not sent yet: replace the queued send (same dedupe key and link field as the first one).
    field = field ?? dataOf(pending).msgField ?? 'receipt_mid'
    return sendMsg(chatId, msg, {
      kind: 'receipt', priority: PRIORITY.receipt, replyTo, threadId: pending.target_thread,
      record: { kind: field === 'picker_mid' ? 'picker' : 'receipt', thread_id: pending.target_thread ?? null, loud: false },
      link: { table: 'pending_input', id: Number(pending.id), field },
      dedupeKey: `pi:${pending.id}:${field}`,
    })
  }

  /**
   * The message arrived: a reaction on the user's message instead of a receipt (👀 it waits in the queue, 👨‍💻 the
   * agent works on it). The receipt or picker that showed the 5 s or the choice is deleted, so nothing stays in the
   * chat. Where a reaction is not possible (no message to react to, the 5 s receipt not out yet, a chat that refuses
   * reactions) the receipt `fallback` is shown as before.
   * @param {{ chatId: number, pendingRow?: object|null, messageIds?: Array<number|null|undefined>, threadId?: string|null,
   *   mode?: string, fallback: object }} o
   */
  function acknowledge({ chatId, pendingRow = null, messageIds = [], threadId = null, mode = 'sent', fallback }) {
    const mids = [...new Set(messageIds.filter(Number.isSafeInteger))].slice(-REACT_MAX)
    const shownMid = pendingRow ? (pendingRow.picker_mid ?? pendingRow.receipt_mid ?? null) : null
    if (!mids.length || (pendingRow && !shownMid)) return pendingRow ? receiptFor(pendingRow, fallback) : null
    if (shownMid) enqueue({ chatId, kind: 'receipt', priority: PRIORITY.receipt, method: 'deleteMessage', params: { message_id: shownMid }, dedupeKey: `del:${chatId}:${shownMid}` })
    const emoji = mode === 'queued' ? REACT_QUEUED : REACT_WORKING
    const last = mids.at(-1)
    for (const mid of mids) {
      const params = { message_id: mid, reaction: [{ type: 'emoji', emoji }] }
      const back = mid === last
        ? { fallback: { method: 'sendMessage', params: { ...receiptParams(fallback), reply_parameters: { message_id: mid, allow_sending_without_reply: true } }, record: { kind: 'receipt' } } }
        : {}
      enqueue({ chatId, kind: 'reaction', priority: PRIORITY.receipt, method: 'setMessageReaction', params, dedupeKey: `react:${chatId}:${mid}`, threadId, ...back })
    }
    return null
  }

  /** The user's messages a pending bundle holds (to react to). */
  const bundleMessageIds = (data, contents = data?.contents ?? []) =>
    [...(data?.message_ids ?? []), ...contents.map(c => c?.messageId), data?.firstMessageId]

  // ---- T3 ----

  async function dispatch(cmd) {
    try {
      const res = await t3.dispatch(cmd)
      return { ok: true, res }
    } catch (error) {
      const code = error?.code ?? 'other'
      return { ok: false, error, code, transient: TRANSIENT.has(code), reason: respondFailureReason(error) }
    }
  }

  async function projectionFor(threadId, fields) {
    if (typeof t3.getThreadProjection !== 'function') return null
    try { return await t3.getThreadProjection(threadId, fields) } catch { return null }
  }

  // ---- pending_input data ----

  const dataOf = p => parseJson(p?.candidates_json, {}) ?? {}
  function savePending(id, patch, data) {
    const next = data === undefined ? patch : { ...patch, candidates_json: data }
    return store.updatePendingInput(Number(id), next)
  }
  function addPending(row, data) {
    return store.addPendingInput({ ...row, candidates_json: { v: 1, ...data } })
  }

  function armTimer(p) {
    const id = Number(p.id)
    disarm(id)
    if (stopped || p.commit_at == null) return
    const ms = Math.max(0, p.commit_at - now())
    timers.set(id, clock.setTimeout(() => {
      timers.delete(id)
      serial(() => commitHold(id)).catch(error => say('error', `telegram responder: hold ${id} failed: ${error?.message ?? error}`))
    }, ms))
  }
  function disarm(id) {
    const timer = timers.get(Number(id))
    if (timer != null) clock.clearTimeout(timer)
    timers.delete(Number(id))
  }

  function routeFeedback(ctx, routeResult, final, pickerShown = false) {
    if (!Number.isSafeInteger(ctx.updateId) || ctx.callbackId) return
    try {
      store.recordRoute({ update_id: ctx.updateId, level: routeResult.level, final: final ?? null, picker_shown: pickerShown })
    } catch {}
  }

  // ---- requests ----

  function getRequest(id) {
    return id == null ? null : store.getRequest(Number(id))
  }

  // Every claim, release and resolve goes through requests.mjs, the one owner of request transitions: it stamps
  // claimedAt (so the notifier's stale-claim sweep leaves a claim in flight alone) and honours the t3Closed note
  // that a closure reported by T3 during a claim leaves behind.

  /** open → claiming; null when someone (the PC, another tap) was faster. */
  function claim(req) {
    return requests.claim(Number(req.id))
  }
  /** claiming → open after a transient failure; closed instead when T3 closed the request meanwhile. */
  function release(req) {
    applyClosed(requests.release(Number(req.id)).effects)
  }
  /** Our answer went through: claiming → done (telegram). */
  function resolve(req, resolution) {
    const effect = requests.resolve(Number(req.id), resolution)
    if (effect) return effect.request
    // The claim was given back meanwhile (stale-claim sweep after a very slow T3): T3 took our answer all the same.
    return store.transitionRequest(Number(req.id), CLOSABLE_STATES, 'done', { resolved_at: now(), resolved_by: 'telegram', resolution_json: resolution ?? null })
  }
  /** Closes an open request without a claim ("Rest am PC", a soft question moved past). Never touches a claim. */
  function closeOpen(req, by, resolution) {
    return store.transitionRequest(Number(req.id), CLOSABLE_STATES, 'done', { resolved_at: now(), resolved_by: by, resolution_json: resolution ?? null })
  }
  /** Closed effects from requests.mjs: their cards lose the buttons (or a queued card is dropped). */
  function applyClosed(effects) {
    for (const eff of effects ?? []) {
      if (eff?.type !== 'closed' || !eff.request) continue
      if (eff.card) closeCard(eff.request, eff.card.state, { answer: eff.card.answer ?? undefined, via: eff.card.via ?? undefined })
      else {
        try { store.cancelOutbox({ request_id: Number(eff.request.id) }) } catch {}
      }
    }
  }

  /** Edits a request's card into its closed form (no buttons). A card still in the queue is dropped instead. */
  function closeCard(req, state, { answer, via } = {}) {
    const owner = store.getOwner()
    const chatId = owner?.chat_id
    if (!chatId) return
    const shown = shownAnswer(parseJson(req.steps_json, null), answer) ?? undefined
    const msg = closedCard({ lang: lang(), thread: refOf(req.thread_id), state, answer: shown, via, at: now(), timeZone: zone(), view })
    if (req.card_message_id) editMsg(chatId, req.card_message_id, msg, { priority: PRIORITY.card, threadId: req.thread_id, requestId: Number(req.id) })
    else {
      try { store.cancelOutbox({ request_id: Number(req.id) }) } catch {}
    }
  }

  /** T3 refused the answer: closed/not found means the PC (or the agent) was faster; anything else is a failure. */
  function onRespondFailure(req, result, ctx, failMsg) {
    if (!result.transient && (result.reason === 'closed' || result.reason === 'not-found' || result.reason === 'not-resumable')) {
      // A closure T3 reported during the claim (t3Closed) says how it really ended; else "answered at the PC".
      const effect = requests.closedElsewhere(Number(req.id), { status: req.source === 'plan' ? 'completed' : 'resolved' })
      if (effect?.card) closeCard(req, effect.card.state, { answer: effect.card.answer ?? undefined, via: effect.card.via ?? 'pc' })
      else if (effect) {
        try { store.cancelOutbox({ request_id: Number(req.id) }) } catch {}
      }
      toast(ctx, rt(lang(), 'toast.closed'))
      event('tg.respond.closed', req.thread_id, { request: Number(req.id), reason: result.reason })
      return { action: 'closed_elsewhere', requestId: Number(req.id) }
    }
    release(req)
    toast(ctx, result.transient ? rt(lang(), 'toast.offline') : rt(lang(), 'toast.atPc'))
    say('warn', `telegram responder: answer to request ${req.id} failed (${result.code}/${result.reason})`)
    event('tg.respond.failed', req.thread_id, { request: Number(req.id), code: result.code, reason: result.reason })
    if (failMsg) failMsg(result)
    return { action: 'failed', requestId: Number(req.id), code: result.code, transient: result.transient }
  }

  // ---- delivering a message to a thread ----

  async function saveFiles(contents, threadId) {
    const files = []
    let tooBig = false
    let voice = false
    for (const c of contents) {
      if (!c?.media?.length) { files.push([]); continue }
      // A voice note that was transcribed (or whose failure was already told) needs no further note.
      if (c.voice && !c.voiceHandled) voice = true
      if (!deps.media?.save) { files.push([]); continue }
      try {
        const saved = await deps.media.save(c, { threadId })
        const list = Array.isArray(saved) ? saved : []
        if (list.some(f => f?.error === 'too_big')) tooBig = true
        files.push(list)
      } catch (error) {
        say('warn', `telegram responder: could not save media: ${error?.message ?? error}`)
        files.push([])
      }
    }
    return { files, tooBig, voice }
  }

  /**
   * Sends contents as a new user message ("mobile") into a thread. Delivery per K13; a steer T3 refuses (Stop
   * reached the run) is queued instead under its own commandId.
   * @returns {Promise<{ok:boolean, mode?:string, commandId?:string, messageId?:string, result?:any, empty?:boolean}>}
   */
  async function sendToThread(threadId, contents, { base, hint = 'start', withHint, restore = false } = {}) {
    const link = linkOf(threadId)
    const useHint = withHint ?? (link ? link.tg_hint !== false && link.tg_hint !== 0 : true)
    const { files, tooBig, voice } = await saveFiles(contents, threadId)
    const text = composeAgentText({ lang: lang(), contents, files, hint: useHint })
    const notes = { tooBig, voice }
    if (!text.trim()) return { ok: false, empty: true, notes }
    if (restore) {
      const r = await dispatch({ type: 'thread.unarchive', commandId: `${base}:unarchive`, threadId })
      if (!r.ok && r.transient) return { ok: false, result: r, notes }
    }
    const projection = await projectionFor(threadId, ['runs', 'providerThreads', 'providerSessions', 'providerTurns'])
    let mode = chooseDelivery(projection, hint)
    let commandId = base
    let r = await dispatch(t3commands.sendMessage({ commandId, threadId, text, mode }))
    if (!r.ok && !r.transient && mode === 'steer') {
      commandId = `${base}:q`
      mode = 'queue'
      r = await dispatch(t3commands.sendMessage({ commandId, threadId, text, mode }))
    }
    if (!r.ok) return { ok: false, result: r, notes }
    // The newest Telegram message of the delivery: the agent's answer quotes it. A spoken message marks the thread
    // for a spoken answer (notifier, setting voiceReplies 'voice'); a typed one clears that.
    const lastMid = [...contents].reverse().map(c => c?.messageId).find(Number.isSafeInteger) ?? null
    const at = now()
    try { store.updateThreadLink(threadId, { last_in_at: at, last_in_mid: lastMid, last_voice_at: contents.some(c => c?.voice) ? at : null }) } catch {}
    return { ok: true, mode, commandId, messageId: commandId, notes }
  }

  function afterDeliveryNotes(chatId, notes, replyTo) {
    if (notes?.voice) sendMsg(chatId, notice({ lang: lang(), key: 'm.voice', icon: '🎙' }), { replyTo })
    if (notes?.tooBig) sendMsg(chatId, notice({ lang: lang(), key: 'm.tooBig' }), { replyTo })
  }

  const receiptMode = mode => (mode === 'steer' ? 'steered' : mode === 'queue' ? 'queued' : 'started')

  // ---- answering a request ----

  function questionState(req) {
    const steps = parseJson(req.steps_json, [])
    const questions = Array.isArray(steps) ? steps : []
    const saved = parseJson(req.answers_json, null) ?? {}
    return { questions, answers: Array.isArray(saved.steps) ? [...saved.steps] : [], selected: { ...(saved.selected ?? {}) } }
  }

  function approvalDetailsOf(req) {
    const d = parseJson(req.steps_json, null)
    return d && typeof d === 'object' && !Array.isArray(d) ? d : {}
  }

  function allowed(req) {
    const list = parseJson(req.allowed_decisions_json, null)
    return Array.isArray(list) && list.length ? list : ['accept', 'decline']
  }

  /** Re-renders a question step card in place (taps on toggles, Weiter, Zurück). */
  function editQuestionCard(req, state) {
    const chatId = store.getOwner()?.chat_id
    if (!chatId || !req.card_message_id) return
    const step = req.step_index ?? 0
    const labels = state.questions.map((q, i) => answerLabels([q], [state.answers[i]])[0])
    const msg = questionCard({
      lang: lang(), thread: refOf(req.thread_id), cardId: String(req.id), questions: state.questions, step,
      answers: labels, selected: state.selected[step] ?? [], view, loud: false,
    })
    editMsg(chatId, req.card_message_id, isOlder(store, req.id, req.card_message_id) ? stampCard(msg, askedOf(req)) : msg, { priority: PRIORITY.card, threadId: req.thread_id, requestId: Number(req.id) })
  }

  /**
   * Records the answer of one step. Moves to the next step (editing the card) or, after the last one, sends every
   * answer to T3 at once (plan 4.3: "Gesendet wird erst, wenn alle Schritte beantwortet sind").
   */
  async function answerStep(req, stepIndex, answer, ctx, opts) {
    const state = questionState(req)
    const total = Math.max(1, state.questions.length)
    const step = Number.isInteger(stepIndex) ? stepIndex : (req.step_index ?? 0)
    state.answers[step] = answer
    delete state.selected[step]
    let next = step + 1
    while (next < total && state.answers[next]) next++
    if (next < total) {
      const updated = store.updateRequest(Number(req.id), { step_index: next, answers_json: { steps: state.answers, selected: state.selected } })
      editQuestionCard(updated, state)
      toast(ctx)
      return { action: 'step', requestId: Number(req.id), step: next }
    }
    store.updateRequest(Number(req.id), { answers_json: { steps: state.answers, selected: state.selected } })
    return submitAnswers(getRequest(req.id), state, ctx, opts)
  }

  async function submitAnswers(req, state, ctx, { base, pendingRow = null, contents = null } = {}) {
    if (!claim(req)) return notOpen(req, ctx, contents)
    const answers = buildAnswers(state.questions, state.answers)
    const labels = answerLabels(state.questions, state.answers)
    const r = await dispatch(t3commands.respondAnswers({ commandId: base, threadId: req.thread_id, requestId: String(req.t3_request_id ?? req.id), answers }))
    if (!r.ok) return onRespondFailure(req, r, ctx, failedReceipt(req.thread_id, pendingRow, ctx))
    resolve(req, { answers, labels, answerText: labels.join(' · ') })
    closeCard(req, 'answered', { answer: labels.join(' · '), via: 'telegram' })
    toast(ctx, rt(lang(), 'toast.done'))
    event('tg.answer', req.thread_id, { request: Number(req.id), kind: 'question' })
    return { action: 'answered', requestId: Number(req.id), answers }
  }

  /** The request is no longer open (between routing and acting, or during a hold): ask, never send. */
  function notOpen(req, ctx, contents) {
    if (contents?.length) {
      return ask(ctx, { reason: closedReasonOf(req), threadId: req.thread_id, requestId: Number(req.id), contents })
    }
    toast(ctx, rt(lang(), 'toast.closed'))
    return { action: 'not_open', requestId: Number(req.id) }
  }

  function closedReasonOf(req) {
    if (req.state === 'open' && req.expires_at != null && req.expires_at <= now()) return 'expired'
    if (req.state === 'done' || req.state === 'claiming') return req.resolved_by === 'telegram' || req.state === 'claiming' ? 'already_answered' : 'answered_elsewhere'
    if (req.state === 'expired') return 'expired'
    if (req.state === 'cancelled') return 'run_ended'
    if (req.state === 'superseded') return 'superseded'
    return 'answered_elsewhere'
  }

  /** A failure receipt with [Erneut] for transient failures; its pending row keeps what to retry. */
  function failedReceipt(threadId, pendingRow, ctx) {
    return result => {
      const chatId = ctx.chatId ?? store.getOwner()?.chat_id
      if (!chatId) return
      if (pendingRow) {
        const retry = result.transient
        store.transitionPendingInput(Number(pendingRow.id), ['active', 'committed', 'picked'], 'failed')
        receiptFor(store.getPendingInput(Number(pendingRow.id)), receiptFinal({ lang: lang(), state: 'failed', thread: refOf(threadId), cardId: retry ? String(pendingRow.id) : undefined }))
      } else if (!ctx.callbackId) {
        sendMsg(chatId, receiptFinal({ lang: lang(), state: 'failed', thread: refOf(threadId) }), { kind: 'receipt', priority: PRIORITY.receipt, replyTo: ctx.messageId })
      }
    }
  }

  async function decide(req, decision, ctx, { base, note = null, pendingRow = null, contents = null } = {}) {
    const decisions = allowed(req)
    let d = decision
    if (d === 'decline' && !decisions.includes('decline') && decisions.includes('cancel')) d = 'cancel'
    if (d === 'accept') {
      // A forged or stale "accept" never passes: only what the card could offer (F2, 4.3).
      const details = approvalDetailsOf(req)
      if (!decisions.includes('accept') || Number(req.redacted) || req.redacted === true || details.pinRequired || pinRequired()) {
        toast(ctx, rt(lang(), 'toast.atPc'), { alert: true })
        return { action: 'refused', requestId: Number(req.id) }
      }
    }
    if (!decisions.includes(d)) {
      toast(ctx, rt(lang(), 'toast.atPc'))
      return { action: 'refused', requestId: Number(req.id) }
    }
    if (!claim(req)) return notOpen(req, ctx, contents)
    const t3id = String(req.t3_request_id ?? req.id)
    const feedback = note && d === 'decline' ? String(note).trim() || undefined : undefined
    let r = await dispatch(t3commands.respondApproval({ commandId: base, threadId: req.thread_id, requestId: t3id, decision: d, ...(feedback ? { feedback } : {}) }))
    let noteLater = null
    if (!r.ok && !r.transient && feedback && r.reason === 'feedback-unsupported') {
      // The provider cannot take a note with the decline: decline plainly, then queue the note as a message.
      r = await dispatch(t3commands.respondApproval({ commandId: `${base}:nofb`, threadId: req.thread_id, requestId: t3id, decision: d }))
      noteLater = feedback
    }
    if (!r.ok) return onRespondFailure(req, r, ctx, failedReceipt(req.thread_id, pendingRow, ctx))
    resolve(req, { decision: d, ...(feedback ? { note: feedback } : {}) })
    closeCard(req, d === 'accept' ? 'approved' : 'declined', { answer: feedback, via: 'telegram' })
    toast(ctx, t(lang(), d === 'accept' ? 'closed.approved' : 'closed.declined'))
    if (noteLater) await dispatch(t3commands.sendMessage({ commandId: `${base}:note`, threadId: req.thread_id, text: noteLater, mode: 'queue' }))
    event('tg.decide', req.thread_id, { request: Number(req.id), decision: d, note: !!feedback })
    return { action: 'decided', requestId: Number(req.id), decision: d }
  }

  async function acceptPlan(req, ctx, { base, pendingRow = null, contents = null } = {}) {
    const plan = await planNow(req)
    if (plan.error) return onRespondFailure(req, plan.error, ctx, failedReceipt(req.thread_id, pendingRow, ctx))
    if (plan.changed) return changedAnswer(plan.changed, ctx, pendingRow)
    if (!claim(req)) return notOpen(req, ctx, contents)
    const planId = String(req.t3_request_id ?? '')
    if (!planId) {
      release(req)
      toast(ctx, rt(lang(), 'toast.atPc'))
      return { action: 'refused', requestId: Number(req.id) }
    }
    const [modeCmd, sendCmd] = t3commands.acceptPlan({ commandId: base, threadId: req.thread_id, planId, text: t(lang(), 'ag.planAccept') })
    const first = await dispatch(modeCmd)
    const r = first.ok ? await dispatch(sendCmd) : first
    if (!r.ok) {
      // "is not active" / "does not exist": the plan changed at the PC.
      const planGone = !r.transient && /not active|does not exist|different project/i.test(`${r.error?.detail ?? ''} ${r.error?.message ?? ''}`)
      return onRespondFailure(req, planGone ? { ...r, reason: 'closed' } : r, ctx, failedReceipt(req.thread_id, pendingRow, ctx))
    }
    resolve(req, { plan: 'accepted' })
    closeCard(req, 'planAccepted', { via: 'telegram' })
    toast(ctx, t(lang(), 'closed.planAccepted'))
    event('tg.plan.accept', req.thread_id, { request: Number(req.id) })
    return { action: 'plan_accepted', requestId: Number(req.id) }
  }

  async function revisePlan(req, contents, ctx, { base, pendingRow = null } = {}) {
    if (!claim(req)) return notOpen(req, ctx, contents)
    const sent = await sendToThread(req.thread_id, contents, { base })
    if (!sent.ok) {
      if (sent.empty) {
        release(req)
        return { action: 'empty' }
      }
      return onRespondFailure(req, sent.result, ctx, failedReceipt(req.thread_id, pendingRow, ctx))
    }
    resolve(req, { plan: 'revised', revised: true })
    closeCard(req, 'planRevised', { answer: mergeContents(contents).text, via: 'telegram' })
    toast(ctx, t(lang(), 'closed.planRevised'))
    afterDeliveryNotes(ctx.chatId, sent.notes, ctx.messageId)
    return { action: 'plan_revised', requestId: Number(req.id), mode: sent.mode }
  }

  /** Closes a question without answering (thread.user-input.dismiss). */
  async function dismiss(req, ctx, { base } = {}) {
    if (!claim(req)) return notOpen(req, ctx, null)
    const r = await dispatch(t3commands.dismissUserInput({ commandId: base, threadId: req.thread_id, requestId: String(req.t3_request_id ?? req.id) }))
    if (!r.ok) return onRespondFailure(req, r, ctx)
    resolve(req, { dismissed: true })
    closeCard(req, 'cancelled', { via: 'telegram' })
    toast(ctx, rt(lang(), 'toast.done'))
    return { action: 'dismissed', requestId: Number(req.id) }
  }

  /** Arms a ForceReply capture ("✏️ Eigene Antwort", "💬 Ablehnen + Notiz", "✏️ Ändern"). Only one at a time. */
  function armCapture(ctx, { req = null, threadId, mode, purpose }) {
    const chatId = ctx.chatId
    for (const old of store.listPendingInputs({ chatId, kind: 'capture' })) store.transitionPendingInput(old.id, 'active', 'cancelled')
    const p = addPending({ kind: 'capture', chat_id: chatId, request_id: req ? Number(req.id) : null, target_thread: threadId, expires_at: now() + CAPTURE_TTL_MS }, { mode, ...(req && mode === 'answer' ? { asked: askedOf(req) } : {}) })
    sendMsg(chatId, forceReplyPrompt({ lang: lang(), thread: refOf(threadId), purpose }), {
      kind: 'force_reply', priority: PRIORITY.receipt, threadId,
      record: { kind: 'force_reply', thread_id: threadId, request_id: req ? Number(req.id) : null, loud: false },
      link: { table: 'pending_input', id: Number(p.id), field: 'force_reply_mid' },
    })
    toast(ctx)
    return { action: 'capture', pendingInputId: Number(p.id), mode }
  }

  /** A button on a request card (level 1). */
  async function onCardButton(req, choice, ctx, base) {
    const kind = choice.cardKind
    const value = String(choice.value ?? '')
    if (kind === CB.question) {
      const c = parseQuestionChoice(value)
      if (!c) { toast(ctx, rt(lang(), 'toast.stale')); return { action: 'stale' } }
      const state = questionState(req)
      const stepNow = req.step_index ?? 0
      if (c.step != null && c.step !== stepNow) { toast(ctx, rt(lang(), 'toast.stale')); return { action: 'stale' } }
      const q = state.questions[stepNow] ?? {}
      const opts = Array.isArray(q.options) ? q.options : []
      switch (c.action) {
        case 'option': {
          if (!(c.n >= 1 && c.n <= opts.length)) { toast(ctx, rt(lang(), 'toast.stale')); return { action: 'stale' } }
          return answerStep(req, stepNow, { option: c.n - 1 }, ctx, { base })
        }
        case 'toggle': {
          if (!(c.n >= 1 && c.n <= opts.length)) { toast(ctx, rt(lang(), 'toast.stale')); return { action: 'stale' } }
          const sel = new Set(state.selected[stepNow] ?? [])
          if (sel.has(c.n)) sel.delete(c.n)
          else sel.add(c.n)
          state.selected[stepNow] = [...sel].sort((a, b) => a - b)
          const updated = store.updateRequest(Number(req.id), { answers_json: { steps: state.answers, selected: state.selected } })
          editQuestionCard(updated, state)
          toast(ctx)
          return { action: 'toggled', selected: state.selected[stepNow] }
        }
        case 'next': {
          const sel = state.selected[stepNow] ?? []
          const min = Math.max(1, Math.trunc(Number(q.minSelections) || 1))
          if (sel.length < min) { toast(ctx, rt(lang(), 'toast.minSelect', { n: min })); return { action: 'too_few' } }
          return answerStep(req, stepNow, { options: sel.map(n => n - 1) }, ctx, { base })
        }
        case 'back': {
          if (stepNow <= 0) { toast(ctx); return { action: 'stale' } }
          state.answers[stepNow - 1] = undefined
          const updated = store.updateRequest(Number(req.id), { step_index: stepNow - 1, answers_json: { steps: state.answers, selected: state.selected } })
          editQuestionCard(updated, state)
          toast(ctx)
          return { action: 'step', step: stepNow - 1 }
        }
        case 'own':
          if (q.allowCustomAnswer === false) { toast(ctx, rt(lang(), 'toast.stale')); return { action: 'stale' } }
          return armCapture(ctx, { req, threadId: req.thread_id, mode: 'answer', purpose: 'answer' })
        case 'pc': {
          // "Rest am PC": only the card closes; the request stays open in T3.
          closeOpen(req, 'pc', { restPc: true })
          closeCard(req, 'restPc', {})
          toast(ctx)
          return { action: 'rest_pc', requestId: Number(req.id) }
        }
      }
      toast(ctx, rt(lang(), 'toast.stale'))
      return { action: 'stale' }
    }
    if (kind === CB.approval) {
      switch (value) {
        case 'accept':
        case 'decline':
        case 'cancel':
          return decide(req, value, ctx, { base })
        case 'note': {
          const details = approvalDetailsOf(req)
          if (!allowed(req).includes('decline') || details.supportsFeedback === false) { toast(ctx, rt(lang(), 'toast.noNote')); return { action: 'refused' } }
          return armCapture(ctx, { req, threadId: req.thread_id, mode: 'deny_note', purpose: 'note' })
        }
        case 'more':
          return showDetails(req, ctx)
        case 'stop':
          return stopThread(req.thread_id, ctx, base)
      }
      toast(ctx, rt(lang(), 'toast.stale'))
      return { action: 'stale' }
    }
    if (kind === CB.plan) {
      if (value === 'accept') return acceptPlan(req, ctx, { base })
      if (value === 'revise') return armCapture(ctx, { req, threadId: req.thread_id, mode: 'revise', purpose: 'reply' })
      if (value === 'full') return showDetails(req, ctx)
    }
    if (value === 'dismiss') return dismiss(req, ctx, { base })
    toast(ctx, rt(lang(), 'toast.stale'))
    return { action: 'stale' }
  }

  /** 'hint' keeps the content on the PC, also when a card is shown again. */
  function detailOf(req) {
    try { return deps.detail?.(req.thread_id) } catch { return 'hint' }
  }

  async function showDetails(req, ctx) {
    if (detailOf(req) === 'hint') {
      toast(ctx, rt(lang(), 'toast.atPc'))
      return { action: 'refused', requestId: Number(req.id) }
    }
    toast(ctx)
    if (deps.cards?.details) {
      await deps.cards.details(req, { chatId: ctx.chatId })
      return { action: 'details', requestId: Number(req.id) }
    }
    const d = approvalDetailsOf(req)
    const thread = refOf(req.thread_id)
    const cls = requestClass(toRouterRequest(req))
    const sends = cls === 'plan'
      ? fullAnswer({ lang: lang(), thread, markdown: String(d.markdown ?? ''), view, kind: 'plan' })
      : approvalDetails({ lang: lang(), thread, view, command: d.command, prompt: d.prompt, files: d.files, cwd: d.cwd, reason: d.reason, appName: d.appName })
    for (const s of sends) {
      enqueue({ chatId: ctx.chatId, kind: 'info', priority: PRIORITY.info, method: s.method, params: s.params, file: s.file, threadId: req.thread_id, record: { kind: 'info', thread_id: req.thread_id, loud: false } })
    }
    if (cls === 'approval') sendCard(req, ctx.chatId, { shownInFull: true })
    return { action: 'details', requestId: Number(req.id) }
  }

  /** Sends a request card (again). The default renderer reads what the notifier stored in steps_json. */
  function sendCard(req, chatId, { repeat = false, shownInFull = false, replyTo = null, hint = null } = {}) {
    const thread = refOf(req.thread_id)
    const cls = requestClass(toRouterRequest(req))
    let msg
    if (cls === 'question') {
      const state = questionState(req)
      const step = req.step_index ?? 0
      msg = questionCard({ lang: lang(), thread, cardId: String(req.id), questions: state.questions, step, answers: state.questions.map((q, i) => answerLabels([q], [state.answers[i]])[0]), selected: state.selected[step] ?? [], view })
    } else if (cls === 'plan') {
      msg = planCard({ lang: lang(), thread, cardId: String(req.id), markdown: String(approvalDetailsOf(req).markdown ?? ''), detail: detailOf(req), view })
    } else if (cls === 'secret') {
      msg = secretNotice({ lang: lang(), thread })
    } else {
      const d = approvalDetailsOf(req)
      msg = approvalCard({
        lang: lang(), thread, cardId: String(req.id), requestKind: d.requestKind ?? req.kind, command: d.command, cwd: d.cwd,
        reason: d.reason, prompt: d.prompt, files: d.files, appName: d.appName, options: allowed(req).map(decision => ({ decision })),
        // The request's own flag also stands for a cut card: it still forbids Allow, but says nothing about secrets.
        supportsFeedback: d.supportsFeedback !== false, redacted: d.redacted === true, pcOnly: !!Number(req.redacted),
        detail: detailOf(req), fullAccess: deps.fullAccess?.(req.thread_id) === true, shownInFull, repeat, view,
      })
    }
    if (hint) msg = withHint(chatId, msg, hint, req)
    return sendMsg(chatId, msg, {
      kind: 'card', priority: PRIORITY.card, replyTo, threadId: req.thread_id, requestId: Number(req.id), asked: askedOf(req),
      record: { kind: 'card', thread_id: req.thread_id, request_id: Number(req.id), loud: msg.disable_notification === false },
      link: { table: 'request', id: Number(req.id), field: 'card_message_id' },
    })
  }

  /** What happened, above the card; before it when a long card leaves no room. */
  function withHint(chatId, msg, hint, req) {
    const line = `⚠ ${escapeHtml(hint)}`
    const text = `${line}\n\n${msg.text}`
    if (text.length <= TEXT_LIMIT) return { ...msg, text }
    sendMsg(chatId, { text: line, parse_mode: 'HTML', disable_notification: true }, { kind: 'receipt', priority: PRIORITY.card, threadId: req.thread_id })
    return msg
  }

  // ---- an answer counts only for what the card showed (lib/asked.mjs) ----

  /** Whether applying this choice gives something away: Allow, accepting a plan, an answer to a question. */
  function isAnswer(choice) {
    if (choice?.type === 'button') return answersWith(choice.cardKind, readStamp(choice.value).choice)
    if (choice?.type === 'decision') return choice.decision === 'accept'
    return ['plan_accept', 'option', 'options', 'text'].includes(choice?.type)
  }

  /**
   * What the user's answer is for: the tag of the request's content now, or null when what they read was something
   * else (or nobody can say).
   * @param {{ choice: object, pendingInputId?: any }} target
   */
  function readAsked(req, target, ctx) {
    const asked = askedOf(req)
    const { choice } = target
    if (choice?.type === 'button') {
      const { tag } = readStamp(choice.value)
      return (tag !== null ? tag === asked : !isOlder(store, req.id, ctx.cardMid)) ? asked : null
    }
    if (target.pendingInputId) {
      // "✏️ Eigene Antwort": the question that was on the card when it was tapped.
      const armed = dataOf(store.getPendingInput(Number(target.pendingInputId))).asked
      if (armed) return armed === asked ? asked : null
    }
    if (!hasChanged(store, req.id)) return asked
    const msg = ctx.update?.message ?? ctx.update?.edited_message
    const mid = msg?.reply_to_message?.message_id
    if (Number.isSafeInteger(mid) && (mid === req.card_message_id || (store.getSent(ctx.chatId, mid)?.kind === 'card' && store.getSent(ctx.chatId, mid).request_id === Number(req.id)))) {
      return isOlder(store, req.id, mid) ? null : asked
    }
    // Allowing always takes a reply to the card (router, K6). A question may also be answered by just writing: that
    // counts once its new card is out and the text came after it.
    if (choice?.type === 'decision' || choice?.type === 'plan_accept') return null
    return req.card_message_id && !isOlder(store, req.id, req.card_message_id) && ctx.messageId > req.card_message_id ? asked : null
  }

  /** The card under the tap is being brought up to date anyway: its changed text is queued or just went out. */
  function cardFollows(req, ctx) {
    if (!ctx.callbackId || ctx.cardMid !== req.card_message_id) return false
    const edit = store.latestCardEdit(req.id)
    if (!edit || edit.payload_json?.asked !== askedOf(req)) return false
    return ['queued', 'sending'].includes(edit.state) || (edit.state === 'sent' && now() - edit.updated_at < EDIT_SHOWS_MS)
  }

  /** The answer was for something else: nothing goes out, and the user gets the card as it is now. */
  function changedAnswer(req, ctx, row = null) {
    const chatId = ctx.chatId ?? row?.chat_id
    if (row) {
      const won = store.transitionPendingInput(Number(row.id), ['active', 'committed', 'picked', 'failed'], 'discarded')
      if (won) receiptFor({ ...won, receipt_mid: row.receipt_mid ?? won.receipt_mid }, receiptFinal({ lang: lang(), state: 'discarded', thread: refOf(req.thread_id) }))
    }
    const hint = rt(lang(), requestClass(toRouterRequest(req)) === 'question' ? 'x.changedAnswer' : 'x.changed')
    const follows = cardFollows(req, ctx)
    toast(ctx, hint, { alert: true })
    if (!follows && chatId && req.state === 'open') sendCard(req, chatId, { replyTo: row ? dataOf(row).firstMessageId ?? null : ctx.messageId, hint })
    event('tg.answer.changed', req.thread_id, { request: Number(req.id) })
    return { action: 'changed', requestId: Number(req.id) }
  }

  /**
   * A plan can still be written while its card is on the phone (T3 streams it under the same id), and the watcher
   * reads it again only when the thread's state moves. So the plan is looked up once more before it is accepted.
   * @returns {Promise<{ changed?: object, error?: object }>} changed: the request as it is now; error: T3 cannot be
   *   reached, so nobody can say
   */
  async function planNow(req) {
    const asked = askedOf(req)
    let plans = null
    try {
      plans = (await t3.getThreadProjection?.(req.thread_id, ['plans']))?.plans
    } catch (error) {
      const code = error?.code ?? 'other'
      if (TRANSIENT.has(code)) return { error: { ok: false, error, code, transient: true, reason: respondFailureReason(error) } }
    }
    const plan = (Array.isArray(plans) ? plans : []).find(p => p?.kind === 'proposed_plan' && String(p.id) === String(req.t3_request_id))
    let fresh = getRequest(req.id)
    if (typeof plan?.markdown === 'string') fresh = storeCardInputs(store, fresh, { cls: 'plan', markdown: plan.markdown })
    return askedOf(fresh) === asked ? {} : { changed: fresh }
  }

  /** Applies a 'request' target now. `contents` are the user's messages (empty for a tap). */
  /** An answer from Telegram to a request; a spoken one marks the thread for a spoken answer, a typed one clears that. */
  async function applyRequest(target, ctx, opts = {}) {
    const result = await applyRequestNow(target, ctx, opts)
    const contents = opts.contents ?? []
    if (contents.length && target?.threadId && ['answered', 'step', 'plan_revised', 'plan_accepted', 'decided'].includes(result?.action)) {
      try { store.updateThreadLink(target.threadId, { last_voice_at: contents.some(c => c?.voice) ? now() : null }) } catch {}
    }
    return result
  }

  async function applyRequestNow(target, ctx, { base, contents = [], pendingRow = null, asked } = {}) {
    const req = getRequest(target.requestId)
    if (!req) {
      toast(ctx, rt(lang(), 'toast.stale'))
      return { action: 'stale' }
    }
    const answer = isAnswer(target.choice)
    // A held answer brings what it was for (`asked`); a direct one is for what its message showed.
    const read = !answer ? null : asked !== undefined ? asked : readAsked(req, target, ctx)
    if (target.pendingInputId) {
      // The ForceReply answer used its capture.
      store.transitionPendingInput(Number(target.pendingInputId), 'active', 'used')
    }
    if (req.state !== 'open' || (req.expires_at != null && req.expires_at <= now())) return notOpen(req, ctx, contents)
    if (answer && read !== askedOf(req)) return changedAnswer(req, ctx, pendingRow)
    const choice = target.choice?.type === 'button' ? { ...target.choice, value: readStamp(target.choice.value).choice } : target.choice ?? {}
    const merged = mergeContents(contents)
    switch (choice.type) {
      case 'button':
        return onCardButton(req, choice, ctx, base)
      case 'option':
        return answerStep(req, choice.stepIndex, { option: choice.index }, ctx, { base, pendingRow, contents })
      case 'options':
        return answerStep(req, choice.stepIndex, { options: choice.indexes }, ctx, { base, pendingRow, contents })
      case 'text': {
        const { files } = await saveFiles(contents, req.thread_id)
        const text = composeAgentText({ lang: lang(), contents, files, hint: false })
        if (!text.trim()) return { action: 'empty' }
        const after = getRequest(req.id)
        if (askedOf(after) !== read) return changedAnswer(after, ctx, pendingRow)
        return answerStep(req, choice.stepIndex, { text }, ctx, { base, pendingRow, contents })
      }
      case 'decision':
        return decide(req, choice.decision, ctx, { base, note: choice.note ?? null, pendingRow, contents })
      case 'plan_accept':
        return acceptPlan(req, ctx, { base, pendingRow, contents })
      case 'plan_revise':
        return revisePlan(req, contents.length ? contents : [{ ...merged, text: choice.text ?? '' }], ctx, { base, pendingRow })
    }
    toast(ctx, rt(lang(), 'toast.stale'))
    return { action: 'stale' }
  }

  // ---- threads ----

  /** Applies a 'thread' target now: a new message to the thread (and the soft question it answers). */
  async function applyThread(target, ctx, { base, contents, pendingRow = null, receipt = null, restore = false } = {}) {
    const threadId = target.threadId
    const sent = await sendToThread(threadId, contents, { base, hint: target.delivery ?? 'start', restore })
    const chatId = ctx.chatId
    if (!sent.ok) {
      if (sent.empty) {
        afterDeliveryNotes(chatId, sent.notes, ctx.messageId)
        return { action: 'empty' }
      }
      failedReceipt(threadId, pendingRow, ctx)(sent.result)
      event('tg.send.failed', threadId, { code: sent.result?.code })
      return { action: 'failed', threadId, code: sent.result?.code, transient: sent.result?.transient }
    }
    if (target.requestId) {
      // A soft question ends with the next user message to its thread (5.6).
      const soft = getRequest(target.requestId)
      if (soft && OPEN_STATES.includes(soft.state)) closeOpen(soft, 'telegram', { via: 'message' })
    }
    try { store.setFocus(chatId, threadId) } catch {}
    const mode = receiptMode(sent.mode)
    if (pendingRow) {
      const data = dataOf(store.getPendingInput(Number(pendingRow.id)))
      savePending(pendingRow.id, {}, { ...data, delivery: { threadId, commandId: sent.commandId, messageId: sent.messageId, mode: sent.mode, at: now() } })
      const row = store.getPendingInput(Number(pendingRow.id))
      acknowledge({
        chatId, pendingRow: row, messageIds: [...bundleMessageIds(data, contents), ctx.messageId], threadId, mode,
        fallback: receiptDelivered({ lang: lang(), cardId: row?.receipt_mid || row?.picker_mid ? String(pendingRow.id) : undefined, thread: refOf(threadId), mode }),
      })
    } else if (receipt?.style === 'arrow' || ctx.messageId) {
      // A certain route only gets a reaction (before: "→ #K7", plan 4.3).
      acknowledge({ chatId, messageIds: [...contents.map(c => c?.messageId), ctx.messageId], threadId, mode, fallback: receiptSure({ thread: refOf(threadId) }) })
    }
    afterDeliveryNotes(chatId, sent.notes, ctx.messageId)
    toast(ctx, rt(lang(), 'toast.done'))
    event('tg.send', threadId, { mode: sent.mode })
    return { action: 'sent', threadId, mode: sent.mode, commandId: sent.commandId }
  }

  /** thread.stop (the web's Stop button); run.interrupt on the active run for servers that lack thread.stop. */
  async function stopThread(threadId, ctx, base) {
    let r = await dispatch(t3commands.stopThread({ commandId: `${base}:stop`, threadId, reason: 'Stopped from Telegram' }))
    if (!r.ok && !r.transient) {
      const projection = await projectionFor(threadId, ['runs'])
      const run = (projection?.runs ?? []).findLast(x => LIVE_RUN.has(x?.status))
      if (run) r = await dispatch(t3commands.interruptRun({ commandId: `${base}:interrupt`, threadId, runId: String(run.id), reason: 'Stopped from Telegram' }))
    }
    const who = threadLabel(refOf(threadId), { titleMax: 30 })
    if (!r.ok) {
      toast(ctx, rt(lang(), 'toast.offline'))
      if (!ctx.callbackId) sendMsg(ctx.chatId, receiptFinal({ lang: lang(), state: 'failed', thread: refOf(threadId) }), { replyTo: ctx.messageId })
      return { action: 'failed', threadId, code: r.code }
    }
    toast(ctx, t(lang(), 'c.stopSent', { who }))
    if (!ctx.callbackId) sendMsg(ctx.chatId, notice({ lang: lang(), key: 'c.stopSent', params: { who } }), { replyTo: ctx.messageId, threadId })
    event('tg.stop', threadId, null)
    return { action: 'stopped', threadId }
  }

  // ---- holds (5 s with receipt) ----

  const RECEIPT_REASON = { only_open_question: 'only', oldest_question: 'oldest', only_soft_question: 'soft', not_newest_card: 'olderCard', level_5: 'handle', level_3b: 'answer', level_3c: 'answer' }

  function startHold(routeResult, ctx) {
    const target = routeResult.target
    const content = routeResult.content
    const decision = target.choice?.type === 'decision' || target.choice?.type === 'plan_accept'
    const req = target.kind === 'request' && isAnswer(target.choice) ? getRequest(target.requestId) : null
    const asked = req ? readAsked(req, target, ctx) : null
    // A ForceReply answer that waits 5 s (older card) has used its capture already. Its mode ("✏️ Eigene Antwort":
    // always free text) is kept, so an edit during the hold is routed the same way.
    let captureMode = null
    if (target.pendingInputId) {
      captureMode = dataOf(store.getPendingInput(Number(target.pendingInputId))).mode ?? null
      store.transitionPendingInput(Number(target.pendingInputId), 'active', 'used')
    }
    // Already the wrong card: no countdown for an answer that cannot count.
    if (req?.state === 'open' && !asked) return changedAnswer(req, ctx)
    const commitAt = now() + (routeResult.holdMs || HOLD_MS)
    const p = addPending({
      kind: 'hold', chat_id: ctx.chatId, request_id: target.requestId != null ? Number(target.requestId) : null,
      target_thread: target.threadId ?? null, commit_at: commitAt, expires_at: commitAt + ASK_TTL_MS,
    }, {
      hold_mode: decision ? 'decision' : 'text', contents: content ? [content] : [], updateIds: [ctx.updateId],
      message_ids: content?.messageId ? [content.messageId] : [], target, level: routeResult.level,
      receipt: routeResult.receipt ?? null, restarted: false, firstMessageId: ctx.messageId, msgField: 'receipt_mid',
      captureMode, onCard: routeResult.level === '1' || routeResult.level === '2' || target.choice?.type === 'decision' || target.choice?.type === 'plan_accept',
      ...(asked ? { asked } : {}),
    })
    const thread = refOf(target.threadId)
    const msg = decision
      ? receiptDecision({ lang: lang(), cardId: String(p.id), thread, decision: target.choice.type === 'plan_accept' ? 'accept' : target.choice.decision })
      : receiptPending({ lang: lang(), cardId: String(p.id), thread, reason: RECEIPT_REASON[routeResult.receipt?.reason] })
    receiptFor(p, msg, { replyTo: ctx.messageId })
    armTimer(p)
    routeFeedback(ctx, routeResult, target.threadId)
    return { action: 'hold', pendingInputId: Number(p.id), commitAt }
  }

  /**
   * What a held answer was for. A hold of 0.1.16-void.9 does not say so: an answer to a question whose content never
   * changed goes through, a yes does not (the user gets the card again).
   */
  function heldFor(data, req, choice) {
    if (data.asked !== undefined || !isAnswer(choice)) return data.asked ?? null
    return choice.type === 'decision' || choice.type === 'plan_accept' || hasChanged(store, req.id) ? null : askedOf(req)
  }

  /** The hold's time is up (or a timer fired late): send what it holds, unless the target changed meanwhile. */
  async function commitHold(id) {
    const row = store.getPendingInput(Number(id))
    if (!row || row.kind !== 'hold' || row.state !== 'active' || row.commit_at == null) return { action: 'stale' }
    const data = dataOf(row)
    if (data.ask) return { action: 'stale' }
    const at = now()
    const step = pendingStep(toRouterPending(row), { type: 'timer' }, at)
    if (step.effect === 'wait') { armTimer(row); return { action: 'wait' } }
    if (step.effect !== 'commit') return { action: step.effect }
    if (at - row.commit_at > HOLD_LATE_MS) {
      // Void Code was down past the 5 s: the user no longer sees a countdown, so nothing goes out on its own.
      return parkHold(row, data, { heading: 'title' })
    }
    const won = store.transitionPendingInput(Number(id), 'active', 'committed')
    if (!won) return { action: 'stale' }
    const ctx = { update: null, updateId: data.updateIds?.[0] ?? null, chatId: row.chat_id, messageId: data.firstMessageId ?? null, callbackId: null, cardMid: null, data: null, answered: true }
    const base = cid('h', row.id)
    const target = data.target ?? {}
    const contents = data.contents ?? []
    if (target.kind === 'request') {
      const req = getRequest(target.requestId)
      if (!req || req.state !== 'open') {
        // Closed during the 5 s: the receipt becomes the ask (never send into a closed request).
        store.transitionPendingInput(Number(id), 'committed', 'discarded')
        return ask(ctx, { reason: req ? closedReasonOf(req) : 'answered_elsewhere', threadId: target.threadId, requestId: target.requestId, contents, replaceOf: row })
      }
      let choice = target.choice?.type === 'text' || target.choice?.type === 'plan_revise'
        ? { ...target.choice, text: mergeContents(contents).text }
        : target.choice
      let answerContents = contents
      let followUp = []
      if ((choice?.type === 'option' || choice?.type === 'options') && contents.length > 1) {
        // "2" and then "und lass die Admin-Sessions in Ruhe" within the 5 s: the extra text must not be lost
        // (5.1 rule 8). A question that takes free text gets the chosen option's label plus the text as one answer;
        // one that does not gets the option, and the text follows as a queued message to the thread.
        const steps = questionState(req).questions
        const stepIndex = Number.isInteger(choice.stepIndex) ? choice.stepIndex : (req.step_index ?? 0)
        const q = steps[stepIndex] ?? null
        const picked = choice.type === 'option' ? { option: choice.index } : { options: choice.indexes }
        const label = q ? answerLabels([q], [picked])[0] : null
        const custom = q && q.allowCustomAnswer !== false && !(req.text_answerable === 0 || req.text_answerable === false)
        if (custom && label) {
          answerContents = [{ ...contents[0], text: label }, ...contents.slice(1)]
          choice = { type: 'text', stepIndex, questionId: choice.questionId ?? q.id ?? null, text: mergeContents(answerContents).text }
        } else {
          answerContents = contents.slice(0, 1)
          followUp = contents.slice(1)
        }
      }
      const result = await applyRequest({ ...target, choice, pendingInputId: undefined }, ctx, { base, contents: answerContents, pendingRow: row, asked: heldFor(data, req, choice) })
      if (followUp.length && ['answered', 'step'].includes(result.action)) {
        const sent = await sendToThread(target.threadId, followUp, { base: `${base}:more`, hint: 'queue' })
        if (!sent.ok && !sent.empty) failedReceipt(target.threadId, null, { ...ctx, messageId: followUp[0]?.messageId ?? ctx.messageId })(sent.result)
      }
      if (result.action === 'decided') {
        // A decision keeps its receipt ("Erlaubt für #Q4"): an approval is not a message one could react to.
        receiptFor(store.getPendingInput(Number(id)), receiptDelivered({ lang: lang(), thread: refOf(target.threadId), decision: result.decision === 'accept' ? 'accept' : 'decline' }))
      } else if (['answered', 'plan_accepted', 'plan_revised', 'step'].includes(result.action)) {
        acknowledge({ chatId: row.chat_id, pendingRow: store.getPendingInput(Number(id)), messageIds: bundleMessageIds(data, contents), threadId: target.threadId, fallback: receiptDelivered({ lang: lang(), thread: refOf(target.threadId), mode: 'sent' }) })
      } else if (result.action === 'closed_elsewhere') {
        receiptFor(store.getPendingInput(Number(id)), closedCard({ lang: lang(), thread: refOf(target.threadId), state: 'answeredPc', via: 'pc', at: now(), timeZone: zone(), view }))
      }
      return { ...result, pendingInputId: Number(id) }
    }
    if (target.kind === 'thread') {
      const result = await applyThread(target, ctx, { base, contents, pendingRow: row })
      return { ...result, pendingInputId: Number(id) }
    }
    return { action: 'stale' }
  }

  /** A hold that should not go out by itself any more becomes a parked bundle with a picker. */
  function parkHold(row, data, { heading = 'title' } = {}) {
    const snapshot = safeSnapshot()
    const candidates = snapshot ? pickerCandidatesFromSnapshot(snapshot, data.target?.threadId) : []
    const p = store.transitionPendingInput(Number(row.id), 'active', 'active', { kind: 'parked', commit_at: null, expires_at: now() + PARK_TTL_MS })
    if (!p) return { action: 'stale' }
    disarm(row.id)
    savePending(row.id, {}, { ...data, hold_mode: undefined, target: undefined, candidates, page: 0, nudged: false, reason: 'late', heading })
    showPicker(store.getPendingInput(Number(row.id)), { field: 'receipt_mid', heading })
    return { action: 'parked', pendingInputId: Number(row.id) }
  }

  function safeSnapshot() {
    try { return deps.getSnapshot?.() ?? null } catch (error) { say('warn', `telegram responder: snapshot failed: ${error?.message ?? error}`); return null }
  }

  function pickerCandidatesFromSnapshot(snapshot, preferThread) {
    // routeToThread with an unknown thread id yields the full picker list (it excludes only that id).
    const r = routeToThread(snapshot, '\u0000none', { messageId: 0, date: now(), topicId: null, kind: 'text', text: '', authored: true, media: [], voice: false, forwarded: null, quote: null, mediaGroupId: null }, { via: 'picker' })
    const list = r.target?.candidates ?? []
    if (preferThread) list.sort((a, b) => (b.threadId === preferThread) - (a.threadId === preferThread))
    return list
  }

  /** Follow-up message, edit, or a button on the hold's receipt / an ask. */
  async function onHold(target, routeResult, ctx) {
    const row = store.getPendingInput(Number(target.pendingInputId))
    if (!row || row.state !== 'active') { toast(ctx, rt(lang(), 'toast.stale')); return { action: 'stale' } }
    const data = dataOf(row)
    const at = now()
    if (target.choice?.type === 'button') return onHoldButton(row, data, target.choice, ctx)
    const content = routeResult.content
    if (target.edit) {
      const contents = (data.contents ?? []).map(c => (c.messageId === content?.messageId ? content : c))
      return editHold(row, data, contents, ctx)
    }
    if (data.ask) {
      // An ask holds one message; another one is routed on its own next time. Keep it simple: append.
      savePending(row.id, {}, { ...data, contents: [...(data.contents ?? []), content].filter(Boolean), message_ids: [...(data.message_ids ?? []), content?.messageId].filter(Boolean) })
      return { action: 'joined', pendingInputId: Number(row.id) }
    }
    const step = pendingStep(toRouterPending(row), { type: 'message', messageId: content?.messageId }, at)
    if (step.effect !== 'joined') return { action: step.effect }
    const contents = [...(data.contents ?? []), content].filter(Boolean)
    const target2 = data.target && data.target.choice?.type === 'text' ? { ...data.target } : data.target
    const updated = savePending(row.id, { commit_at: step.pending.commit_at }, {
      ...data, contents, target: target2, restarted: step.pending.restarted, message_ids: step.pending.message_ids,
      updateIds: [...(data.updateIds ?? []), ctx.updateId],
    })
    armTimer(updated)
    routeFeedback(ctx, routeResult, row.target_thread)
    return { action: 'joined', pendingInputId: Number(row.id), commitAt: updated.commit_at }
  }

  /**
   * An edit of a held message (5.5: "Bearbeitung ersetzt den Inhalt"). What the first text meant is worked out again
   * from the edited one: "2" edited to "3" answers option 3. A decision ("ja" on an approval or plan card) never
   * changes into another decision on its own: an edit that is no longer the same word cancels the hold and brings
   * the card back, so the user taps what they mean. When the edit no longer answers the request at all, the bundle
   * is parked for the picker; nothing goes out on a guess.
   */
  function editHold(row, data, contents, ctx) {
    const id = Number(row.id)
    const target = data.target ?? null
    if (data.ask || !target || target.kind !== 'request') {
      // A plain message to a thread (or an ask, which never sends by itself): the new text simply replaces the old.
      savePending(id, {}, { ...data, contents })
      return { action: 'replaced', pendingInputId: id }
    }
    const req = getRequest(target.requestId)
    const snapshot = safeSnapshot()
    const merged = mergeContents(contents)
    const r = req && snapshot && OPEN_STATES.includes(req.state)
      ? routeToThread(snapshot, row.target_thread ?? target.threadId, merged, {
          via: data.level ?? '2', request: toRouterRequest(req), onCard: data.onCard !== false, captureMode: data.captureMode ?? null,
        })
      : null
    const next = r?.target
    const sameRequest = next?.kind === 'request' && String(next.requestId) === String(target.requestId)
    const wasDecision = target.choice?.type === 'decision' || target.choice?.type === 'plan_accept'
    if (wasDecision) {
      const same = sameRequest && next.choice?.type === target.choice.type && (next.choice.decision ?? null) === (target.choice.decision ?? null)
      if (same) {
        savePending(id, {}, { ...data, contents })
        return { action: 'replaced', pendingInputId: id }
      }
      const won = store.transitionPendingInput(id, 'active', 'discarded')
      if (!won) return { action: 'stale' }
      disarm(id)
      receiptFor(won, receiptFinal({ lang: lang(), state: 'discarded', thread: refOf(row.target_thread) }))
      if (req && OPEN_STATES.includes(req.state)) sendCard(req, ctx.chatId ?? row.chat_id, { repeat: true, replyTo: ctx.messageId ?? null })
      event('tg.hold.edit_cancelled', row.target_thread, { request: Number(target.requestId) })
      return { action: 'edit_cancelled', pendingInputId: id }
    }
    if (sameRequest) {
      // The timer keeps running: an edit is a correction, not a new message.
      const asked = isAnswer(next.choice) ? data.asked ?? readAsked(req, next, ctx) ?? 'changed' : undefined
      savePending(id, {}, { ...data, contents, target: { ...next, pendingInputId: undefined }, asked })
      return { action: 'replaced', pendingInputId: id }
    }
    if (req && OPEN_STATES.includes(req.state) && next?.kind === 'reshow') {
      const won = store.transitionPendingInput(id, 'active', 'discarded')
      if (!won) return { action: 'stale' }
      disarm(id)
      receiptFor(won, receiptFinal({ lang: lang(), state: 'discarded', thread: refOf(row.target_thread) }))
      sendCard(req, ctx.chatId ?? row.chat_id, { repeat: true, replyTo: ctx.messageId ?? null })
      return { action: 'edit_cancelled', pendingInputId: id }
    }
    disarm(id)
    return parkHold(row, { ...data, contents }, { heading: 'title' })
  }

  async function onHoldButton(row, data, choice, ctx) {
    const value = String(choice.value ?? '')
    const at = now()
    if (data.ask) return onAskButton(row, data, choice, ctx)
    if (choice.cardKind !== CB.receipt) { toast(ctx, rt(lang(), 'toast.stale')); return { action: 'stale' } }
    if (value === 'other') {
      const step = pendingStep(toRouterPending(row), { type: 'other' }, at)
      if (step.effect !== 'show_picker') { toast(ctx); return { action: step.effect } }
      disarm(row.id)
      for (const u of data.updateIds ?? []) { try { store.markRouteCorrected(u) } catch {} }
      toast(ctx)
      return parkHold(row, { ...data, corrected: true }, { heading: 'title' })
    }
    if (value === 'discard' || value === 'undo') {
      const won = store.transitionPendingInput(Number(row.id), 'active', 'discarded')
      if (!won) { toast(ctx, rt(lang(), 'toast.stale')); return { action: 'stale' } }
      disarm(row.id)
      receiptFor(won, receiptFinal({ lang: lang(), state: value === 'undo' ? 'undone' : 'discarded', thread: refOf(row.target_thread) }))
      toast(ctx)
      return { action: value === 'undo' ? 'undone' : 'discarded', pendingInputId: Number(row.id) }
    }
    toast(ctx, rt(lang(), 'toast.stale'))
    return { action: 'stale' }
  }

  // ---- receipts after delivery: recall, "bitte ignorieren", retry ----

  /**
   * The pending row behind a receipt button, found from the tap itself: the callback's cardId must name a row of
   * this chat whose receipt or picker message is the very message that was tapped. Anything else is no receipt.
   * @param {Ctx} ctx
   */
  function receiptRowFor(ctx) {
    const parts = typeof ctx.data === 'string' ? ctx.data.split('|') : []
    if (parts[0] !== 'v1' || parts[1] !== CB.receipt || !/^\d{1,15}$/.test(parts[2] ?? '')) return null
    const row = store.getPendingInput(Number(parts[2]))
    if (!row || row.chat_id !== ctx.chatId || ctx.cardMid == null) return null
    return row.receipt_mid === ctx.cardMid || row.picker_mid === ctx.cardMid ? row : null
  }

  async function onReceiptAfter(row, value, ctx) {
    const data = dataOf(row)
    const threadId = data.delivery?.threadId ?? row.target_thread
    if (value === 'retry' && row.state === 'failed') {
      const won = store.transitionPendingInput(Number(row.id), 'failed', 'committed')
      if (!won) { toast(ctx); return { action: 'stale' } }
      const target = data.target ?? (threadId ? { kind: 'thread', threadId, delivery: 'start' } : null)
      if (!target) { toast(ctx, rt(lang(), 'toast.stale')); return { action: 'stale' } }
      const base = cid('h', row.id, `r${data.attempt ?? 1}`)
      savePending(row.id, {}, { ...data, attempt: (data.attempt ?? 1) + 1 })
      const rctx = { ...ctx, messageId: data.firstMessageId ?? null }
      if (target.kind === 'request') {
        const choice = target.choice?.type === 'text' || target.choice?.type === 'plan_revise' ? { ...target.choice, text: mergeContents(data.contents).text } : target.choice
        const result = await applyRequest({ ...target, choice, pendingInputId: undefined }, rctx, { base, contents: data.contents ?? [], pendingRow: won, asked: heldFor(data, getRequest(target.requestId) ?? {}, choice) })
        if (result.action === 'changed') ctx.answered = true // its words stay the answer to this tap
        if (result.action === 'decided') receiptFor(store.getPendingInput(Number(row.id)), receiptDelivered({ lang: lang(), thread: refOf(threadId), mode: 'sent' }))
        else if (['answered', 'plan_accepted', 'plan_revised'].includes(result.action)) acknowledge({ chatId: row.chat_id, pendingRow: store.getPendingInput(Number(row.id)), messageIds: bundleMessageIds(data), threadId, fallback: receiptDelivered({ lang: lang(), thread: refOf(threadId), mode: 'sent' }) })
        return result
      }
      return applyThread(target, rctx, { base, contents: data.contents ?? [], pendingRow: won })
    }
    // A delivery from a hold ends in 'committed', one from the picker in 'picked'; both can be taken back.
    if ((value === 'recall' || value === 'ignore') && (row.state === 'committed' || row.state === 'picked') && data.delivery) {
      const d = data.delivery
      if (now() - d.at > UNDO_WINDOW_MS) { toast(ctx, rt(lang(), 'toast.tooLate')); return { action: 'too_late' } }
      if (value === 'recall') {
        const projection = await projectionFor(d.threadId, ['runs'])
        const run = (projection?.runs ?? []).find(r => r?.userMessageId === d.messageId && r?.status === 'queued')
        if (!run) { toast(ctx, rt(lang(), 'toast.tooLate')); return { action: 'too_late' } }
        const r = await dispatch({ type: 'queued-run.cancel', commandId: cid('h', row.id, 'recall'), threadId: d.threadId, runId: String(run.id) })
        if (!r.ok) { toast(ctx, r.transient ? rt(lang(), 'toast.offline') : rt(lang(), 'toast.tooLate')); return { action: 'failed', code: r.code } }
        store.transitionPendingInput(Number(row.id), row.state, 'recalled')
        receiptFor(row, receiptFinal({ lang: lang(), state: 'recalled', thread: refOf(d.threadId) }))
        toast(ctx)
        event('tg.recall', d.threadId, null)
        return { action: 'recalled', pendingInputId: Number(row.id) }
      }
      const r = await dispatch(t3commands.sendMessage({ commandId: cid('h', row.id, 'ignore'), threadId: d.threadId, text: t(lang(), 'ag.ignore'), mode: chooseDelivery(await projectionFor(d.threadId, ['runs', 'providerThreads', 'providerSessions', 'providerTurns']), 'queue') }))
      if (!r.ok) { toast(ctx, rt(lang(), 'toast.offline')); return { action: 'failed', code: r.code } }
      store.transitionPendingInput(Number(row.id), row.state, 'ignored')
      receiptFor(row, receiptFinal({ lang: lang(), state: 'ignoreSent', thread: refOf(d.threadId) }))
      toast(ctx)
      return { action: 'ignore_sent', pendingInputId: Number(row.id) }
    }
    toast(ctx, rt(lang(), 'toast.stale'))
    return { action: 'stale' }
  }

  // ---- picker (parked bundle) ----

  function pageOf(data) {
    const all = data.candidates ?? []
    const pages = Math.max(1, Math.ceil(all.length / PICKER_PAGE_SIZE))
    const page = Math.min(Math.max(0, data.page ?? 0), pages - 1)
    return { items: all.slice(page * PICKER_PAGE_SIZE, (page + 1) * PICKER_PAGE_SIZE), more: pages > 1, page, pages }
  }

  const BADGE = { '❓': 'question', '🔐': 'approval', '📋': 'plan', '▶': 'running' }

  function showPicker(row, { field, heading, replyTo = null, fresh = false } = {}) {
    const data = dataOf(row)
    const { items, more } = pageOf(data)
    const merged = mergeContents(data.contents ?? [])
    const msg = pickerCard({
      lang: lang(), cardId: String(row.id), excerpt: merged.text || (merged.media.length ? '📎' : ''),
      candidates: items.map(c => ({ thread: refOf(c.threadId), badge: BADGE[c.badge] ?? null })),
      more, heading: heading ?? data.heading ?? 'title', backlog: (data.contents ?? []).length,
    })
    if (fresh) {
      // A new message (the nudge): it must appear at the bottom of the chat, not edit an old one. The old picker
      // loses its buttons, because only the newest picker message counts for a tap.
      const old = row.picker_mid ?? row.receipt_mid
      if (old) editMsg(row.chat_id, old, { ...msg, reply_markup: undefined })
      return sendMsg(row.chat_id, msg, { kind: 'picker', priority: PRIORITY.receipt, replyTo, record: { kind: 'picker', loud: false }, link: { table: 'pending_input', id: Number(row.id), field: 'picker_mid' } })
    }
    return receiptFor(row, msg, { field, replyTo })
  }

  function startPicker(routeResult, ctx) {
    const target = routeResult.target
    const content = routeResult.content
    if (target.pendingInputId) {
      const row = store.getPendingInput(Number(target.pendingInputId))
      if (row && row.state === 'active' && row.kind === 'parked') {
        const data = dataOf(row)
        if (target.edit) {
          savePending(row.id, {}, { ...data, contents: (data.contents ?? []).map(c => (c.messageId === content?.messageId ? content : c)) })
          return { action: 'replaced', pendingInputId: Number(row.id) }
        }
        const contents = [...(data.contents ?? []), content].filter(Boolean)
        const updated = savePending(row.id, {}, { ...data, contents, message_ids: [...(data.message_ids ?? []), content?.messageId].filter(Boolean), updateIds: [...(data.updateIds ?? []), ctx.updateId] })
        showPicker(updated, { heading: data.heading })
        routeFeedback(ctx, routeResult, null, true)
        return { action: 'joined', pendingInputId: Number(row.id) }
      }
    }
    const candidates = [...(target.candidates ?? [])]
    if (target.preselect) candidates.sort((a, b) => (b.threadId === target.preselect) - (a.threadId === target.preselect))
    const heading = target.reason === 'backlog' ? 'backlog' : target.reason === 'none' ? 'none' : 'title'
    const p = addPending({ kind: 'parked', chat_id: ctx.chatId, expires_at: now() + PARK_TTL_MS }, {
      contents: content ? [content] : [], updateIds: [ctx.updateId], message_ids: content?.messageId ? [content.messageId] : [],
      candidates, page: 0, nudged: false, reason: target.reason, heading, firstMessageId: ctx.messageId, level: routeResult.level, msgField: 'picker_mid',
    })
    showPicker(p, { heading, replyTo: ctx.messageId })
    routeFeedback(ctx, routeResult, null, true)
    return { action: 'picker', pendingInputId: Number(p.id), candidates: candidates.length }
  }

  async function onPickerTap(target, ctx) {
    const row = store.getPendingInput(Number(target.pendingInputId))
    if (!row || row.state !== 'active' || row.kind !== 'parked') { toast(ctx, rt(lang(), 'toast.stale')); return { action: 'stale' } }
    const data = dataOf(row)
    const value = String(target.choice?.value ?? '')
    if (value === 'more') {
      const next = { ...data, page: ((data.page ?? 0) + 1) % pageOf(data).pages }
      showPicker(savePending(row.id, {}, next))
      toast(ctx)
      return { action: 'next_page', page: next.page }
    }
    if (value === 'discard') {
      const won = store.transitionPendingInput(Number(row.id), 'active', 'discarded')
      if (!won) { toast(ctx); return { action: 'stale' } }
      receiptFor(won, receiptFinal({ lang: lang(), state: 'discarded' }), { field: 'picker_mid' })
      toast(ctx)
      return { action: 'discarded', pendingInputId: Number(row.id) }
    }
    if (value === 'new') { toast(ctx, rt(lang(), 'toast.notPhase1')); return { action: 'not_available' } }
    const m = /^c(\d{1,2})$/.exec(value)
    const { items } = pageOf(data)
    const cand = m ? items[Number(m[1])] : null
    if (!cand) { toast(ctx, rt(lang(), 'toast.stale')); return { action: 'stale' } }
    return pickThread(row, data, cand.threadId, ctx)
  }

  /** The user chose the thread: route the bundle inside it (5.7) and act at once (no second hold). */
  async function pickThread(row, data, threadId, ctx) {
    const won = store.transitionPendingInput(Number(row.id), 'active', 'picked', { target_thread: threadId })
    if (!won) { toast(ctx); return { action: 'stale' } }
    try { store.setFocus(row.chat_id, threadId) } catch {}
    if (data.corrected) for (const u of data.updateIds ?? []) { try { store.markRouteCorrected(u, threadId) } catch {} }
    else for (const u of data.updateIds ?? []) { try { store.recordRoute({ update_id: u, level: data.level ?? '10', final: threadId, picker_shown: true }) } catch {} }
    const contents = data.contents ?? []
    const merged = mergeContents(contents)
    const snapshot = safeSnapshot()
    const base = cid('p', row.id)
    const rctx = { ...ctx, messageId: data.firstMessageId ?? null }
    if (!snapshot) {
      // Without a snapshot the safe thing is a plain message to the chosen thread; never an answer to a request.
      const res = await applyThread({ kind: 'thread', threadId, delivery: 'start' }, rctx, { base, contents, pendingRow: { ...won, receipt_mid: won.picker_mid ?? won.receipt_mid } })
      return res
    }
    const r = routeToThread(snapshot, threadId, merged, { via: 'picker' })
    const pendingRow = { ...won, receipt_mid: won.picker_mid ?? won.receipt_mid }
    const result = await applyResult({ ...r, holdMs: 0, content: merged }, rctx, { base, contents, pendingRow })
    if (r.target.kind === 'request' && result.action === 'decided') {
      receiptFor(pendingRow, receiptDelivered({ lang: lang(), thread: refOf(threadId), mode: 'sent' }))
    } else if (r.target.kind === 'request' && ['answered', 'plan_accepted', 'plan_revised', 'step'].includes(result.action)) {
      acknowledge({ chatId: row.chat_id, pendingRow, messageIds: bundleMessageIds(data, contents), threadId, fallback: receiptDelivered({ lang: lang(), thread: refOf(threadId), mode: 'sent' }) })
    }
    return result
  }

  // ---- asks (never send without a tap) ----

  const CLOSED_REASON = { answered_elsewhere: 'answeredPc', expired: 'expired', run_ended: 'runEnded', superseded: 'cancelled', not_open: 'answeredPc' }

  /**
   * Parks the contents and asks what to do. Used for confirm targets (closed request, archived thread, approval
   * pending, edit after send) and for requests that closed during a hold.
   */
  function ask(ctx, { reason, threadId = null, requestId = null, contents = [], replaceOf = null }) {
    const chatId = ctx.chatId
    const kindOfAsk = reason === 'archived' ? 'archived' : reason === 'approval_pending' ? 'approval_pending' : reason === 'edited_after_send' ? 'edited' : 'closed'
    const p = addPending({
      kind: 'hold', chat_id: chatId, request_id: requestId != null ? Number(requestId) : null, target_thread: threadId,
      commit_at: null, expires_at: now() + ASK_TTL_MS,
    }, {
      hold_mode: 'decision', ask: kindOfAsk, reason, contents, message_ids: contents.map(c => c?.messageId).filter(Boolean),
      firstMessageId: ctx.messageId ?? dataOf(replaceOf).firstMessageId ?? null, updateIds: ctx.updateId != null ? [ctx.updateId] : [], msgField: 'picker_mid',
    })
    const thread = refOf(threadId)
    const who = threadLabel(thread, { titleMax: 30 })
    const cb = choice => encodeCallback(CB.closed, String(p.id), choice)
    const btn = (label, choice, style) => ({ text: label, callback_data: cb(choice), ...(style ? { style } : {}) })
    let msg
    if (kindOfAsk === 'closed') {
      const req = getRequest(requestId)
      const res = parseJson(req?.resolution_json, null) ?? {}
      const answer = shownAnswer(parseJson(req?.steps_json, null), Array.isArray(res.labels) ? res.labels.join(', ') : res.note) ?? undefined
      if (reason === 'already_answered') {
        const bits = []
        if (answer) bits.push(quote(lang(), String(answer).slice(0, 24)))
        msg = { text: [escapeHtml(rt(lang(), 'x.answeredTg', { who, detail: bits.length ? ` (${bits.join(', ')})` : '' })), escapeHtml(t(lang(), 'x.ask', { who }))].join('\n'), parse_mode: 'HTML', disable_notification: true, reply_markup: { inline_keyboard: [[btn(t(lang(), 'b.send'), 'send', 'primary'), btn(t(lang(), 'b.discard'), 'discard')]] } }
      } else {
        msg = closedElsewhereAsk({ lang: lang(), cardId: String(p.id), thread, reason: CLOSED_REASON[reason] ?? 'answeredPc', answer, at: req?.resolved_at ?? undefined, timeZone: zone() })
      }
    } else if (kindOfAsk === 'archived') {
      msg = { text: [escapeHtml(rt(lang(), 'x.archived', { who })), escapeHtml(rt(lang(), 'x.archivedAsk'))].join('\n'), parse_mode: 'HTML', disable_notification: true, reply_markup: { inline_keyboard: [[btn(rt(lang(), 'b.restoreSend'), 'send', 'primary'), btn(t(lang(), 'b.discard'), 'discard')]] } }
    } else if (kindOfAsk === 'approval_pending') {
      const req = getRequest(requestId)
      const rows = []
      const canNote = req && allowed(req).includes('decline') && approvalDetailsOf(req).supportsFeedback !== false
      if (canNote) rows.push([btn(t(lang(), 'b.denyNote'), 'note')])
      rows.push([btn(rt(lang(), 'b.sendAfter'), 'after'), btn(t(lang(), 'b.discard'), 'discard')])
      msg = { text: escapeHtml(rt(lang(), 'x.approvalPending', { who })), parse_mode: 'HTML', disable_notification: true, reply_markup: { inline_keyboard: rows } }
    } else {
      msg = editedNotice({ lang: lang(), cardId: String(p.id) })
    }
    if (replaceOf && (replaceOf.receipt_mid || replaceOf.picker_mid)) {
      // The hold's receipt turns into the ask, so the chat shows one message, not two.
      store.updatePendingInput(Number(p.id), { picker_mid: replaceOf.receipt_mid ?? replaceOf.picker_mid })
      editMsg(chatId, replaceOf.receipt_mid ?? replaceOf.picker_mid, msg, { threadId })
    } else {
      sendMsg(chatId, msg, { kind: 'receipt', priority: PRIORITY.receipt, replyTo: ctx.messageId, threadId, record: { kind: 'receipt', thread_id: threadId, loud: false }, link: { table: 'pending_input', id: Number(p.id), field: 'picker_mid' } })
    }
    toast(ctx)
    return { action: 'ask', reason, pendingInputId: Number(p.id), threadId }
  }

  async function onAskButton(row, data, choice, ctx) {
    const value = String(choice.value ?? '')
    if (data.ask === 'stop') return onStopPick(row, data, value, ctx)
    if (value === 'discard') {
      const won = store.transitionPendingInput(Number(row.id), 'active', 'discarded')
      if (!won) { toast(ctx); return { action: 'stale' } }
      receiptFor(won, receiptFinal({ lang: lang(), state: 'discarded' }), { field: 'picker_mid' })
      toast(ctx)
      return { action: 'discarded', pendingInputId: Number(row.id) }
    }
    const threadId = row.target_thread
    const contents = data.contents ?? []
    const rctx = { ...ctx, messageId: data.firstMessageId ?? null }
    const base = cid('a', row.id)
    if (data.ask === 'approval_pending' && value === 'note') {
      const req = getRequest(row.request_id)
      const won = store.transitionPendingInput(Number(row.id), 'active', 'committed')
      if (!won) { toast(ctx); return { action: 'stale' } }
      if (!req || req.state !== 'open') {
        store.transitionPendingInput(Number(row.id), 'committed', 'discarded')
        return ask(rctx, { reason: req ? closedReasonOf(req) : 'answered_elsewhere', threadId, requestId: row.request_id, contents, replaceOf: { ...won, receipt_mid: won.picker_mid } })
      }
      const { files } = await saveFiles(contents, threadId)
      const note = composeAgentText({ lang: lang(), contents, files, hint: false })
      const result = await decide(req, 'decline', ctx, { base, note, pendingRow: won, contents })
      if (result.action === 'decided') receiptFor({ ...won, receipt_mid: won.picker_mid }, receiptDelivered({ lang: lang(), thread: refOf(threadId), decision: 'decline' }))
      return result
    }
    const sendNow = value === 'send' || (data.ask === 'approval_pending' && value === 'after') || (data.ask === 'edited' && value === 'send')
    if (!sendNow || (choice.cardKind !== CB.closed && choice.cardKind !== CB.notice)) { toast(ctx, rt(lang(), 'toast.stale')); return { action: 'stale' } }
    if (!threadId) {
      // An edit of a message whose thread is unknown: let the user pick.
      const updated = store.transitionPendingInput(Number(row.id), 'active', 'active', { kind: 'parked', expires_at: now() + PARK_TTL_MS })
      if (!updated) { toast(ctx); return { action: 'stale' } }
      const snapshot = safeSnapshot()
      savePending(row.id, {}, { ...data, ask: undefined, hold_mode: undefined, candidates: snapshot ? pickerCandidatesFromSnapshot(snapshot) : [], page: 0, heading: 'title' })
      showPicker(store.getPendingInput(Number(row.id)), { field: 'picker_mid' })
      toast(ctx)
      return { action: 'picker', pendingInputId: Number(row.id) }
    }
    const won = store.transitionPendingInput(Number(row.id), 'active', 'committed')
    if (!won) { toast(ctx); return { action: 'stale' } }
    // "Danach senden": queue it behind the run that waits for the approval.
    const delivery = value === 'after' ? 'queue' : 'start'
    const pendingRow = { ...won, receipt_mid: won.picker_mid }
    return applyThread({ kind: 'thread', threadId, delivery }, rctx, { base, contents, pendingRow, restore: data.ask === 'archived' })
  }

  async function onStopPick(row, data, value, ctx) {
    if (value === 'discard') {
      const won = store.transitionPendingInput(Number(row.id), 'active', 'discarded')
      if (won) receiptFor(won, receiptFinal({ lang: lang(), state: 'discarded' }), { field: 'picker_mid' })
      toast(ctx)
      return { action: 'discarded' }
    }
    const m = /^c(\d{1,2})$/.exec(value)
    const cand = m ? (data.candidates ?? [])[Number(m[1])] : null
    if (!cand) { toast(ctx, rt(lang(), 'toast.stale')); return { action: 'stale' } }
    const won = store.transitionPendingInput(Number(row.id), 'active', 'committed', { target_thread: cand.threadId })
    if (!won) { toast(ctx); return { action: 'stale' } }
    const result = await stopThread(cand.threadId, ctx, cid('s', row.id))
    if (result.action === 'stopped') receiptFor({ ...won, receipt_mid: won.picker_mid }, notice({ lang: lang(), key: 'c.stopSent', params: { who: threadLabel(refOf(cand.threadId), { titleMax: 30 }) } }), { field: 'picker_mid' })
    return result
  }

  // ---- ignore / reshow ----

  async function onIgnore(target, routeResult, ctx) {
    const l = lang()
    const chatId = ctx.chatId
    switch (target.reason) {
      case 'locked': {
        toast(ctx, t(l, 'c.locked'))
        if (!ctx.callbackId) {
          const last = Number(store.kvGet('telegram:lockedNoticeAt', 0)) || 0
          if (now() - last >= LOCKED_NOTICE_MS) {
            store.kvSet('telegram:lockedNoticeAt', now())
            sendMsg(chatId, notice({ lang: l, key: 'c.locked', icon: '🔒' }), { replyTo: ctx.messageId })
          }
        }
        return { action: 'locked' }
      }
      case 'unsupported':
        sendMsg(chatId, notice({ lang: l, key: target.what === 'sticker' ? 'm.sticker' : 'm.unsupported' }), { replyTo: ctx.messageId })
        return { action: 'unsupported' }
      case 'secret_at_pc':
        toast(ctx, rt(l, 'toast.atPc'))
        if (!ctx.callbackId) sendMsg(chatId, secretNotice({ lang: l, thread: refOf(target.threadId), loud: false }), { replyTo: ctx.messageId, threadId: target.threadId })
        return { action: 'secret_at_pc' }
      case 'empty_after_prefix':
        sendMsg(chatId, { text: escapeHtml(rt(l, 'm.emptyAfterTag')), parse_mode: 'HTML', disable_notification: true }, { replyTo: ctx.messageId })
        return { action: 'empty_after_prefix' }
      case 'already_resolved': {
        toast(ctx, rt(l, 'toast.closed'))
        // The card still shows buttons (an edit got lost): close it now.
        const req = getRequest(target.requestId)
        if (req && !OPEN_STATES.includes(req.state)) closeCard(req, req.resolved_by === 'telegram' ? 'answered' : 'answeredPc', {})
        return { action: 'already_resolved' }
      }
      case 'stale_card': {
        // Buttons on a receipt whose hold already committed (recall / ignore / retry) end up here.
        // The router may not name the row (pending ids and request ids share a number space, so a request with
        // the same id hides it); the tapped message itself identifies the receipt.
        const row = receiptRowFor(ctx)
        if (row) return onReceiptAfter(row, String(ctx.data).split('|')[3], ctx)
        toast(ctx, rt(l, 'toast.stale'))
        return { action: 'stale' }
      }
      case 'stale_capture':
        if (target.pendingInputId) store.transitionPendingInput(Number(target.pendingInputId), 'active', 'cancelled')
        toast(ctx)
        return { action: 'stale_capture' }
      default:
        // group, membership, service, duplicate, empty, unsupported_update: the service decides (leaveChat, …).
        toast(ctx)
        return { action: 'ignored', reason: target.reason }
    }
  }

  async function onReshow(target, ctx) {
    const req = getRequest(target.requestId)
    toast(ctx)
    if (!req) return { action: 'stale' }
    if (!OPEN_STATES.includes(req.state)) return { action: 'not_open', requestId: Number(req.id) }
    if (deps.cards?.reshow) await deps.cards.reshow(req, { reason: target.reason, chatId: ctx.chatId, replyTo: ctx.messageId })
    else sendCard(req, ctx.chatId, { repeat: true, replyTo: ctx.messageId })
    event('tg.reshow', req.thread_id, { request: Number(req.id), reason: target.reason })
    return { action: 'reshow', requestId: Number(req.id), reason: target.reason }
  }

  // ---- the entry point ----

  /** Applies a RouteResult. Used by handle() and after a picker pick (holdMs forced to 0). */
  async function applyResult(routeResult, ctx, { base = baseFor(ctx), contents, pendingRow = null } = {}) {
    const target = routeResult.target ?? { kind: 'ignore', reason: 'empty' }
    const list = contents ?? (routeResult.content ? (routeResult.content.parts ?? [routeResult.content]) : [])
    switch (target.kind) {
      case 'request':
        if (routeResult.holdMs > 0) return startHold(routeResult, ctx)
        routeFeedback(ctx, routeResult, target.threadId)
        try { store.setFocus(ctx.chatId, target.threadId) } catch {}
        return applyRequest(target, ctx, { base, contents: list, pendingRow })
      case 'thread':
        if (routeResult.holdMs > 0) return startHold(routeResult, ctx)
        routeFeedback(ctx, routeResult, target.threadId)
        return applyThread(target, ctx, { base, contents: list, pendingRow, receipt: routeResult.receipt })
      case 'hold':
        return onHold(target, routeResult, ctx)
      case 'picker':
        if (target.choice?.type === 'button') return onPickerTap(target, ctx)
        if (pendingRow) {
          // A pick routed into a deleted thread: show the picker again over the same bundle.
          const data = dataOf(store.getPendingInput(Number(pendingRow.id)))
          store.transitionPendingInput(Number(pendingRow.id), ['picked', 'committed'], 'active', { kind: 'parked' })
          savePending(pendingRow.id, {}, { ...data, candidates: target.candidates ?? [], page: 0 })
          showPicker(store.getPendingInput(Number(pendingRow.id)))
          toast(ctx)
          return { action: 'picker', pendingInputId: Number(pendingRow.id) }
        }
        return startPicker(routeResult, ctx)
      case 'confirm':
        routeFeedback(ctx, routeResult, target.threadId ?? null)
        return ask(ctx, { reason: target.reason, threadId: target.threadId ?? null, requestId: target.requestId ?? null, contents: list, replaceOf: pendingRow })
      case 'reshow':
        return onReshow(target, ctx)
      case 'command': {
        if (target.cancelCaptureId) store.transitionPendingInput(Number(target.cancelCaptureId), 'active', 'cancelled')
        const c = target.command
        if (c?.name === 'callback' && c.cardKind === CB.receipt) {
          // A receipt button whose hold is no longer active (the snapshot only lists active rows): recall, ignore, retry.
          const row = receiptRowFor(ctx)
          if (row) return onReceiptAfter(row, c.value, ctx)
        }
        if (!deps.commands) { toast(ctx); return { action: 'command_unhandled' } }
        const out = await deps.commands.handle(target, ctx, { base })
        toast(ctx)
        return out
      }
      case 'ignore':
        return onIgnore(target, routeResult, ctx)
      case 'stranger':
        // Pairing and the stranger notice are the service's (lib/pairing.mjs); a stranger's tap still gets its answer.
        toast(ctx)
        return { action: 'stranger' }
    }
    toast(ctx)
    return { action: 'ignored', reason: 'unknown_target' }
  }

  const api = {
    /**
     * Carries out one routed update. Never throws for T3 or Telegram trouble (the user gets a receipt instead);
     * programming errors still surface. Calls are serialized.
     * @param {import('./router.mjs').RouteResult} routeResult
     * @param {any} update the Telegram update the route was made for
     */
    handle(routeResult, update) {
      return serial(async () => {
        const ctx = contextOf(update, store.getOwner()?.chat_id ?? null)
        try {
          return await applyResult(routeResult, ctx)
        } finally {
          toast(ctx)
        }
      })
    },

    /**
     * Commits holds whose time is up, sends the 10-min nudge for parked bundles, expires old asks, pickers and
     * captures. The service may call it on its own schedule; start() also runs it every TICK_MS.
     */
    tick() {
      return serial(async () => {
        const at = now()
        let done = 0
        for (const h of store.dueHolds(at)) {
          if (dataOf(h).ask) continue
          await commitHold(h.id)
          done++
        }
        for (const p of store.listPendingInputs({ kind: 'parked' })) {
          const data = dataOf(p)
          if (!data.nudged && at - (p.created_at ?? at) >= PARK_NUDGE_MS) {
            savePending(p.id, {}, { ...data, nudged: true, heading: 'nudge' })
            showPicker(store.getPendingInput(p.id), { fresh: true, heading: 'nudge' })
          }
        }
        for (const p of store.expiredPendingInputs(at)) {
          const won = store.transitionPendingInput(p.id, 'active', 'expired')
          if (!won) continue
          disarm(p.id)
          if (p.kind === 'parked' || (p.kind === 'hold' && dataOf(p).ask)) receiptFor(won, receiptFinal({ lang: lang(), state: 'discarded' }), { field: 'picker_mid' })
        }
        return done
      })
    },

    /** Re-arms the timers of holds that survived a restart, frees requests stuck in 'claiming', starts the tick. */
    start() {
      stopped = false
      for (const h of store.listPendingInputs({ kind: 'hold', includeExpired: true })) {
        if (h.commit_at != null && !dataOf(h).ask) armTimer(h)
      }
      // A claim that never finished (hard kill mid-answer). The service awaits the previous responder's stop()
      // before starting this one, so no dispatch of ours is in flight here. A closure T3 noted during the claim
      // closes the request; else it is open again and the watcher closes it if T3 got the answer.
      for (const r of store.listOpenRequests({ states: ['claiming'] })) release(r)
      try { noteEarlierEdits(store) } catch (error) { say('warn', `telegram responder: cards of an earlier version: ${error?.message ?? error}`) }
      const loop = () => {
        if (stopped) return
        tickTimer = clock.setTimeout(() => {
          api.tick().catch(error => say('error', `telegram responder: tick failed: ${error?.message ?? error}`)).finally(loop)
        }, TICK_MS)
      }
      loop()
    },

    stop() {
      stopped = true
      for (const id of [...timers.keys()]) disarm(id)
      if (tickTimer != null) clock.clearTimeout(tickTimer)
      tickTimer = null
      return chain
    },

    /** For commands.mjs: a message to a thread outside the routing (e.g. "Antworten" on a done card is a capture). */
    sendCard: (requestId, chatId, opts) => {
      const req = getRequest(requestId)
      return req ? sendCard(req, chatId, opts) : null
    },
    stopThread,
    /**
     * "/stopp" without a thread: "Welchen Thread soll ich stoppen?" over the running threads. Kept as an ask (a
     * decision hold without timer), so a typed message never joins it and a tap stops exactly the chosen thread.
     * @param {Ctx} ctx
     * @param {string[]} threadIds running threads, most relevant first
     */
    askStop(ctx, threadIds) {
      const candidates = threadIds.slice(0, PICKER_PAGE_SIZE).map(threadId => ({ threadId }))
      const p = addPending({ kind: 'hold', chat_id: ctx.chatId, commit_at: null, expires_at: now() + ASK_TTL_MS }, {
        hold_mode: 'decision', ask: 'stop', candidates, contents: [], message_ids: [], msgField: 'picker_mid',
      })
      const msg = pickerCard({ lang: lang(), cardId: String(p.id), candidates: candidates.map(c => ({ thread: refOf(c.threadId), badge: 'running' })), heading: 'stop' })
      sendMsg(ctx.chatId, msg, { kind: 'picker', priority: PRIORITY.receipt, replyTo: ctx.messageId, record: { kind: 'picker', loud: false }, link: { table: 'pending_input', id: Number(p.id), field: 'picker_mid' } })
      return { action: 'stop_picker', pendingInputId: Number(p.id), candidates: candidates.length }
    },
    /** Waits until queued work is done (tests). */
    idle: () => chain,
  }
  return api
}
