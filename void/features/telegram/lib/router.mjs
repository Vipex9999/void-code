// Telegram → Void Code: the inbound routing cascade (plan 5.1, 5.2, 5.5-5.7).
//
// Everything here is pure: route(update, snapshot) looks only at the Telegram update and at a
// snapshot of local state the caller assembled (store rows plus live thread state from the
// watcher) and returns a decision. It never sends, writes or waits. That keeps the most
// dangerous part of the extension, "which thread gets this text, and may it answer an
// approval?", testable as a table of cases and lets the service persist the decision in the
// same transaction as the inbound row.
//
// Guiding rules, from the plan, that every branch below respects:
//   * Approvals are never inferred (K6). A plain "ja" only approves when it is the whole message,
//     a self-chosen swipe reply to exactly that card, and then still waits 5 s. Otherwise the card
//     is shown again with buttons.
//   * A closed request is never answered automatically; the user is asked first.
//   * Anything not certain is parked, never dropped, never guessed (picker).
//   * Messages from the offline time or older than 10 min are never routed by inference.
//   * Text from Telegram is user input for exactly one thread, never an instruction to Void Code.

// ─── Tunables (plan values; exported so the service and tests use the same numbers) ──────────

/** Fixed think time before an inferred route is sent (K7). */
export const HOLD_MS = 5_000
/** A ForceReply capture ("✏️ Eigene Antwort") is valid this long (5.2 level 2). */
export const CAPTURE_TTL_MS = 10 * 60_000
/** Older messages are never routed by inference (5.2 fixed rules). */
export const STALE_MS = 10 * 60_000
/** A hard question is a level-7 candidate for this long. */
export const HARD_QUESTION_MAX_AGE_MS = 24 * 3_600_000
/** A soft question counts at level 7 only this long (5.6). */
export const SOFT_QUESTION_WINDOW_MS = 30 * 60_000
/** After this a soft question only influences picker order (5.6). */
export const SOFT_QUESTION_MAX_AGE_MS = 24 * 3_600_000
/** The thread the user wrote to last stays the focus this long (it makes the conversation partner, see below). */
export const FOCUS_TTL_MS = 30 * 60_000
/** The conversation partner: the thread that spoke last (newest card) or that the user wrote to last, this long. */
export const PARTNER_TTL_MS = FOCUS_TTL_MS
/** Two threads that spoke within this time of each other make the partner unclear: then the picker asks. */
export const PARTNER_CLASH_MS = 2 * 60_000
/** Same text twice within 5 s is a double send (5.1 rule 5). */
export const DUPLICATE_WINDOW_MS = 5_000
/** Parked content is kept 24 h (5.5). */
export const PARK_TTL_MS = 24 * 3_600_000
/** One silent nudge after 10 min without a pick (5.5). */
export const PARK_NUDGE_MS = 10 * 60_000
/** A new unaddressed message joins a parked bundle only while that bundle is this fresh. */
export const PARK_JOIN_WINDOW_MS = 10 * 60_000
/** "↩ Zurückholen" is offered this long after a queued message was delivered (5.5). */
export const UNDO_WINDOW_MS = 2 * 60_000
/** The picker shows at most 6 threads plus "Mehr…" (5.5). */
export const PICKER_PAGE_SIZE = 6
/** Option text matching threshold (5.2). */
export const FUZZY_THRESHOLD = 0.85
/** Thread handles: 2 characters from this alphabet (K5). */
export const HANDLE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

// ─── Snapshot shape (what the caller hands in) ───────────────────────────────────────────────
//
// Column names follow plan 6.9. Fields marked "live" come from the watcher (T3 shell), not from
// the store; fields marked "extra" are not columns in 6.9 and must be added by the store (or kept
// in a JSON column) for the router to use them; every extra field is optional and the router
// degrades to the safe choice when it is missing.

/**
 * @typedef {Object} OwnerRow             owner table
 * @property {number} user_id
 * @property {number} chat_id
 */

/**
 * @typedef {Object} ThreadInfo           thread_link row + live state
 * @property {string} thread_id
 * @property {string} handle              2 chars, e.g. "K7"
 * @property {string} [project_id]
 * @property {string} [project_title]
 * @property {string} [project_alias]     extra: short alias for "@alias" (e.g. folder basename)
 * @property {string} [title_cache]
 * @property {string} [provider]
 * @property {number|null} [topic_id]
 * @property {number|null} [last_loud_out_at]
 * @property {number|null} [last_in_at]
 * @property {number|null} [handle_assigned_at] extra: when this handle was given to this thread;
 *   protects 3b against a handle that was released and re-used since the quoted card was sent
 * @property {string} [status]            live: T3 run status ('idle'|'preparing'|'queued'|'starting'|'running'|'waiting'|'completed'|...)
 * @property {boolean} [can_steer]        live: provider supports steering a running turn
 * @property {boolean} [archived]         live
 * @property {boolean} [deleted]          live (or thread_link kept after T3 removed the thread)
 * @property {boolean} [user_only_pending] live: a secret/link card (userOnly) is waiting at the PC
 * @property {number|null} [last_activity_at] live: last T3 activity, for picker order
 */

/**
 * @typedef {Object} QuestionStep         one entry of request.steps_json (T3 UserInputQuestion)
 * @property {string} [id]
 * @property {string} [header]
 * @property {string} [question]
 * @property {{label:string, value?:string, description?:string}[]} [options]
 * @property {boolean} [multiSelect]
 * @property {boolean} [allowCustomAnswer]  missing = allowed (Claude/Codex always offer "Other")
 */

/**
 * @typedef {Object} RequestRow           request table
 * @property {string} id                  short card id (also the callback cardId)
 * @property {string} thread_id
 * @property {string} [source]            'runtime'|'user_input'|'plan'|'mcp_ask'|'soft'|'secret'
 * @property {string} [kind]              T3 RuntimeRequestKind ('command'|'file-read'|'file-change'|'permission'|'mcp-elicitation'|'user_input'|...) or 'plan'|'soft'|'telegram_ask'
 * @property {number|boolean} [text_answerable]
 * @property {QuestionStep[]|string|null} [steps_json]
 * @property {number} [step_index]
 * @property {string[]|string|null} [allowed_decisions_json]  T3 decisions offered: accept|acceptForSession|acceptAlways|decline|cancel
 * @property {number|boolean} [redacted]  command/diff shortened or redacted → only "decline" from Telegram
 * @property {boolean} [user_only]        extra: secret/link card; never relayed
 * @property {string} state               'created'|'pending_send'|'sending'|'open'|'claiming'|'resolved'|'expired'|'cancelled'|'superseded'|'undeliverable'
 * @property {number} created_at
 * @property {number|null} [expires_at]
 * @property {number|null} [resolved_at]
 * @property {string|null} [resolved_by]  'telegram'|'desktop'|'agent'|'timeout'|'system'
 * @property {number|null} [card_message_id]
 */

/**
 * @typedef {Object} SentRow              sent_msg table
 * @property {number} message_id
 * @property {string|null} [thread_id]
 * @property {string|null} [request_id]
 * @property {'card'|'info'|'receipt'|'echo'|'force_reply'|'overview'} kind
 * @property {number|null} [topic_id]
 * @property {number} [created_at]
 */

/**
 * @typedef {Object} PendingInput         pending_input table
 * @property {string} id                  also the callback cardId of its receipt/picker
 * @property {'hold'|'parked'|'capture'} kind
 * @property {number} [chat_id]
 * @property {number|null} [topic_id]
 * @property {string|null} [batch_id]
 * @property {string|null} [request_id]
 * @property {string|null} [target_thread]
 * @property {number|null} [commit_at]
 * @property {number|null} [receipt_mid]
 * @property {number|null} [picker_mid]
 * @property {number|null} [force_reply_mid]
 * @property {string} state               hold: 'holding'|'committed'|'discarded'; parked: 'parked'|'picked'|'discarded'|'expired'; capture: 'armed'|'used'|'cancelled'|'expired'
 * @property {number|null} [expires_at]
 * @property {'answer'|'deny_note'|'revise'} [mode]  extra (capture): what the ForceReply asked for
 * @property {'text'|'decision'} [hold_mode]  extra (hold): 'decision' holds (K6 yes/no) never absorb follow-up text
 * @property {number[]} [message_ids]     extra: Telegram message ids in the bundle (edits replace content)
 * @property {boolean} [restarted]        extra (hold): the timer already restarted once
 * @property {boolean} [nudged]           extra (parked): the 10-min nudge was sent
 * @property {number} [created_at]        extra
 * @property {number} [updated_at]        extra: last message added (parked join window)
 */

/**
 * @typedef {Object} InboundRef           what an earlier own message of the user was routed to (3c, edits)
 * @property {string|null} [target_thread]
 * @property {string|null} [target_request]
 * @property {string} [state]             inbound.state, e.g. 'delivered'|'holding'|'parked'|'discarded'
 */

/**
 * @template K, V
 * @typedef {((key: K) => V|null|undefined) | Map<K, V> | Record<string, V>} Lookup
 */

/**
 * @typedef {Object} RouterSnapshot
 * @property {number} now                 epoch ms
 * @property {OwnerRow|null} owner
 * @property {number} [botId]             our bot's user id (3b: reply to OUR message)
 * @property {boolean} [locked]           /sperren active: ignore every input until unlocked at the PC
 * @property {boolean} [alwaysAsk]        setting "Zuordnung: Immer fragen": inferred routes go to the picker
 * @property {boolean} [pinRequired]      PIN guards "Erlauben"; a typed "ja" can then never approve
 * @property {number|null} [onlineSince]  epoch ms the poller came back; older messages are backlog
 * @property {RequestRow[]} openRequests  all requests in a non-terminal state (at least 'open')
 * @property {Lookup<string, RequestRow>} [requestById]  any request incl. closed ones (cards, 3)
 * @property {Lookup<number, SentRow>} sentIndex          by Telegram message_id
 * @property {ThreadInfo[]} handles       known threads (thread_link + live)
 * @property {PendingInput[]} pendingInputs  active and recent holds/parks/captures of the owner chat
 * @property {Lookup<number, InboundRef>} [inboundIndex]  own earlier messages by message_id (3c, edits)
 * @property {{message_id:number, text:string, date:number, reply_to_mid?:number|null}[]} [recentInbound]
 *   the owner's last messages (date in ms) for the double-send rule
 * @property {{thread_id:string, set_at:number}|null} [focus]  focus_hint
 * @property {{message_id?:number, thread_id?:string|null, request_id?:string|null, at:number}|null} [lastLoud]
 *   newest loud bot message in the chat (receipts and echoes are silent and never count)
 * @property {{message_id:number, thread_id:string|null, at:number}[]} [recentCards]
 *   the newest cards (requests and results, loud or silent) of the last 30 min, for the conversation partner
 */

// ─── Result shape ────────────────────────────────────────────────────────────────────────────

/**
 * @typedef {Object} Content              normalized user content of one message
 * @property {number} messageId
 * @property {number} date                epoch ms
 * @property {number|null} topicId
 * @property {'text'|'media'|'location'|'contact'|'sticker'|'unsupported'|'service'|'empty'} kind
 * @property {string} text                text or caption (prefix already stripped when routed by level 5)
 * @property {boolean} authored           false for forwarded content: never read as yes/no, option, command or prefix
 * @property {{type:string, file_id:string, file_unique_id?:string, file_name?:string, mime_type?:string, file_size?:number, duration?:number, local_path?:string}[]} media
 * @property {boolean} voice
 * @property {string} [transcript]       a voice note as text (service hearVoice(), plan 7.1); also in `text` when there is no
 *                                        caption, so it answers a question or revises a plan, but never as a yes/no
 *                                        (plainAuthoredText takes only typed text)
 * @property {boolean} [voiceHandled]     the user already saw the transcript or why there is none
 * @property {{from:string}|null} forwarded
 * @property {string|null} quote          the part of the replied message the user quoted
 * @property {string|null} mediaGroupId
 * @property {string|null} [what]         for 'unsupported'/'sticker': the Telegram field name
 */

/**
 * @typedef {{type:'button', cardKind:string, value:string}
 *   | {type:'option', stepIndex:number, questionId:string|null, index:number}
 *   | {type:'options', stepIndex:number, questionId:string|null, indexes:number[]}
 *   | {type:'text', stepIndex:number|null, questionId:string|null, text:string}
 *   | {type:'decision', decision:'accept'|'decline', note?:string}
 *   | {type:'plan_accept'}
 *   | {type:'plan_revise', text:string}} Choice
 */

/**
 * @typedef {Object} Target
 * @property {'request'|'thread'|'command'|'picker'|'hold'|'confirm'|'reshow'|'ignore'|'stranger'} kind
 *   request  answer this request now (or after holdMs)          threadId, requestId, choice
 *   thread   send a new message to the thread                   threadId, delivery, requestId? (soft question it answers)
 *   command  run a bot command                                  command, threadId? (reply context), cancelCaptureId?
 *   picker   park the content and show/extend the picker        reason, candidates, preselect, pendingInputId? (join)
 *   hold     join an existing hold, or a tap on its receipt     pendingInputId, edit?, restartTimer?, choice?
 *   confirm  ask before sending (closed request, archived, ...)  reason, threadId, requestId?, options
 *   reshow   send the request's card again with buttons         requestId, threadId, reason
 *   ignore   nothing goes to T3; reason tells the caller what to say (or toast)
 *   stranger not the owner (or not paired yet): pairing/stranger flow
 * @property {string} [threadId]
 * @property {string} [requestId]
 * @property {Choice} [choice]
 * @property {{name:string, args:string, lang:'de'|'en'|null, raw:string, cardKind?:string, cardId?:string, value?:string}} [command]
 * @property {'start'|'steer'|'queue'} [delivery]
 * @property {string} [reason]
 * @property {string} [requestClass]
 * @property {string[]} [options]
 * @property {{threadId:string, handle:string, badge:string, requestId:string|null}[]} [candidates]
 * @property {string|null} [preselect]
 * @property {string} [pendingInputId]
 * @property {boolean} [edit]
 * @property {boolean} [restartTimer]
 * @property {boolean} [collective]
 * @property {string|null} [projectFilter]
 * @property {string} [cancelCaptureId]
 * @property {string[]} [requestIds]
 * @property {number} [fromId]
 * @property {number} [chatId]
 * @property {string} [chatType]
 * @property {string} [status]
 */

/**
 * @typedef {Object} RouteResult
 * @property {'pre'|'1'|'2'|'3'|'3b'|'3c'|'5'|'6'|'7'|'10'} level   'pre' = decided by preprocessing (gate, lock, duplicate, edit, join)
 * @property {Target} target
 * @property {number} holdMs              0 = act now; HOLD_MS = show receipt, wait, then act
 * @property {{style:'arrow'|'hold', reason:string, threadId:string, requestId?:string|null}} [receipt]
 * @property {Content} [content]
 */

// ─── Small helpers ───────────────────────────────────────────────────────────────────────────

/** Reads a lookup that may be a function, a Map or a plain object. */
function look(src, key) {
  if (src == null || key == null) return null
  if (typeof src === 'function') return src(key) ?? null
  if (src instanceof Map) return src.get(key) ?? null
  return Object.prototype.hasOwnProperty.call(src, String(key)) ? src[String(key)] ?? null : null
}

function parseJson(value, fallback) {
  if (value == null) return fallback
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return fallback }
}

const LIVE_STATUSES = new Set(['preparing', 'queued', 'starting', 'running', 'waiting'])

/**
 * Folds text for comparisons: case, umlauts, punctuation and spacing do not matter.
 * "Mach's!" and "machs" compare equal; "Älter" and "aelter" too.
 * @param {string} s
 */
export function foldText(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ß/g, 'ss').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
    .normalize('NFKD').replace(/\p{M}+/gu, '') // é → e, after the German folds so ä stays "ae"
    .replace(/['’`´]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

// ─── Yes / no ────────────────────────────────────────────────────────────────────────────────

const YES_WORDS = new Set([
  'ja', 'jaa', 'jaaa', 'jo', 'joa', 'jap', 'jep', 'jup', 'jawohl', 'jawoll', 'j',
  'klar', 'klaro', 'sicher', 'genau', 'gerne', 'gern', 'passt', 'einverstanden', 'zustimmen',
  'erlauben', 'erlaube', 'erlaubt', 'freigeben', 'ausfuehren', 'mach', 'machs', 'los',
  'ok', 'okay', 'okey', 'oki', 'okidoki',
  'yes', 'yeah', 'yea', 'yep', 'yup', 'y', 'sure', 'allow', 'approve', 'approved', 'accept',
  'fine', 'alright', 'agreed', 'go',
])
const NO_WORDS = new Set([
  'nein', 'nee', 'ne', 'noe', 'noee', 'nicht', 'ablehnen', 'abgelehnt', 'ablehnung',
  'verweigern', 'verweigert', 'niemals', 'keinesfalls',
  'no', 'nope', 'nah', 'n', 'deny', 'denied', 'decline', 'declined', 'reject', 'rejected', 'never', 'dont',
])
// Words that carry no decision of their own; a message made only of these is no answer.
const NEUTRAL_WORDS = new Set([
  'bitte', 'please', 'pls', 'plz', 'danke', 'thanks', 'thx', 'thank', 'you', 'doch', 'ruhig',
  'einfach', 'mal', 'das', 'es', 'so', 'alles', 'lieber', 'besser', 'dann', 'also', 'na', 'gut',
  'sehr', 'schon', 'it', 'that', 'do', 'ahead', 'weiter',
])
const YES_PHRASES = new Set(['do it', 'go ahead', 'go for it', 'sounds good', 'all right', 'leg los', 'mach weiter', 'yes please'])
const NO_PHRASES = new Set([
  'auf keinen fall', 'bloss nicht', 'no way', 'do not', 'dont do it', 'do not do it',
  'mach das nicht', 'mach es nicht', 'machs nicht', 'nicht machen', 'nicht ausfuehren', 'lieber nicht', 'besser nicht',
])
const YES_EMOJI = new Set(['👍', '✅', '✔', '👌', '🆗', '☑'])
const NO_EMOJI = new Set(['👎', '❌', '🚫', '✖', '⛔', '🙅'])

/**
 * Is the WHOLE message a yes or a no word (K6 a)? Anything else, including "ja?" (a question
 * back), "ja, aber …" or a mixed "ja nein", is null. Kept deliberately narrow: a wrong "yes"
 * costs far more than a tap.
 * @param {string} text
 * @returns {'yes'|'no'|null}
 */
export function yesNo(text) {
  const raw = String(text ?? '').trim()
  if (!raw || raw.length > 40) return null
  if (/[?？]\s*$/.test(raw)) return null
  const bare = raw.replace(/[\u{1F3FB}-\u{1F3FF}️‍\s!.]/gu, '')
  if (bare && [...bare].every(ch => YES_EMOJI.has(ch))) return 'yes'
  if (bare && [...bare].every(ch => NO_EMOJI.has(ch))) return 'no'
  const folded = foldText(raw)
  if (!folded) return null
  if (NO_PHRASES.has(folded)) return 'no'
  if (YES_PHRASES.has(folded)) return 'yes'
  let yes = false
  let no = false
  for (const t of folded.split(' ')) {
    if (NO_WORDS.has(t)) no = true
    else if (YES_WORDS.has(t)) yes = true
    else if (!NEUTRAL_WORDS.has(t)) return null
  }
  if (yes === no) return null
  return yes ? 'yes' : 'no'
}

const PLAN_ACCEPT_WORDS = new Set([
  'umsetzen', 'implementieren', 'annehmen', 'loslegen', 'starten', 'start', 'bauen',
  'implement', 'build', 'execute', 'proceed', 'plan', 'den', 'the',
])

/**
 * Accepts a proposed plan: a yes word, or "umsetzen"/"implement" and friends (5.7).
 * @param {string} text
 */
export function isPlanAccept(text) {
  const raw = String(text ?? '').trim()
  if (!raw || raw.length > 40 || /[?？]\s*$/.test(raw)) return false
  if (yesNo(raw) === 'yes') return true
  const folded = foldText(raw)
  if (!folded) return false
  let accept = false
  for (const t of folded.split(' ')) {
    if (NO_WORDS.has(t)) return false
    if (PLAN_ACCEPT_WORDS.has(t)) { if (t !== 'plan' && t !== 'den' && t !== 'the') accept = true; continue }
    if (YES_WORDS.has(t)) { accept = true; continue }
    if (!NEUTRAL_WORDS.has(t)) return false
  }
  return accept
}

// ─── Options ─────────────────────────────────────────────────────────────────────────────────

const ORDINALS = new Map()
{
  const de = [['erst', 1], ['zweit', 2], ['dritt', 3], ['viert', 4], ['fuenft', 5], ['sechst', 6], ['siebt', 7], ['siebent', 7], ['acht', 8], ['neunt', 9], ['zehnt', 10]]
  for (const [stem, n] of de) for (const end of ['e', 'er', 'es', 'en', 'em']) ORDINALS.set(stem + end, n)
  const words = {
    eins: 1, zwei: 2, drei: 3, vier: 4, fuenf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10,
    first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    '1st': 1, '2nd': 2, '3rd': 3, '4th': 4, '5th': 5, '6th': 6, '7th': 7, '8th': 8, '9th': 9, '10th': 10,
  }
  for (const [w, n] of Object.entries(words)) ORDINALS.set(w, n)
}
const LAST_WORDS = new Set(['letzte', 'letzter', 'letztes', 'letzten', 'last'])
const OPTION_FILLERS = new Set([
  'die', 'der', 'das', 'den', 'dem', 'the', 'a', 'an', 'nimm', 'nehme', 'nehm', 'nehmen', 'ich', 'i',
  'take', 'choose', 'pick', 'waehle', 'waehl', 'lieber', 'bitte', 'please', 'option', 'variante',
  'antwort', 'answer', 'nummer', 'nr', 'number', 'punkt', 'davon', 'auswahl', 'choice', 'mal', 'dann',
  'also', 'doch', 'mit', 'with', 'go', 'for', 'id', 'will', 'ok', 'okay',
])
const LIST_JOINERS = new Set(['und', 'and', 'sowie', 'plus', 'u'])

/** One token → an option number (1-based), or null. */
function tokenNumber(t, count) {
  if (/^\d{1,2}$/.test(t)) return Number(t)
  if (ORDINALS.has(t)) return ORDINALS.get(t)
  if (LAST_WORDS.has(t)) return count
  return null
}

/**
 * Normalized edit-distance similarity in [0,1]. Inputs should be folded already.
 * When the length difference alone already rules out the threshold, the cheap upper bound
 * (1 - lengthGap/maxLength, itself below FUZZY_THRESHOLD) is returned instead of the exact value:
 * a long free-text message is then never compared character by character with every option.
 */
export function similarity(a, b) {
  a = String(a ?? '').slice(0, 300); b = String(b ?? '').slice(0, 300)
  if (a === b) return 1
  if (!a.length || !b.length) return 0
  const bound = 1 - Math.abs(a.length - b.length) / Math.max(a.length, b.length)
  if (bound < FUZZY_THRESHOLD) return bound
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  let cur = new Array(b.length + 1)
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    ;[prev, cur] = [cur, prev]
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length)
}

/** The forms of an option label worth comparing against ("… (empfohlen)" also without the note). */
function optionForms(opt) {
  const forms = new Set()
  for (const s of [opt?.label, opt?.value]) {
    if (!s) continue
    forms.add(foldText(s))
    forms.add(foldText(String(s).replace(/\s*[([][^)\]]*[)\]]\s*$/, '')))
  }
  forms.delete('')
  return [...forms]
}

/**
 * Matches a typed answer against the options of one question step (5.2 "Optionsfragen").
 * "2", "2.", "Nr. 2", "die zweite", "the second one", "letzte", or an option text that is at
 * least 85 % similar select that option. In a multi-select step "1 und 3" / "1, 3" select both.
 * @param {string} text
 * @param {{label:string, value?:string}[]} options
 * @param {{multi?: boolean}} [opts]
 * @returns {{kind:'option', index:number} | {kind:'options', indexes:number[]} | {kind:'out_of_range', number:number} | null}
 *   index is 0-based; null = not an option choice (free text)
 */
export function matchOption(text, options, { multi = false } = {}) {
  const count = Array.isArray(options) ? options.length : 0
  if (!count) return null
  const raw = String(text ?? '').trim()
  if (!raw) return null
  const folded = foldText(raw)
  if (!folded) return null
  const tokens = folded.split(' ').filter(t => !OPTION_FILLERS.has(t))

  // A single number or ordinal ("the second one" keeps a trailing "one").
  let single = null
  if (tokens.length === 1) single = tokenNumber(tokens[0], count)
  else if (tokens.length === 2 && tokens[1] === 'one' && ORDINALS.has(tokens[0]) && !/^\d/.test(tokens[0])) single = ORDINALS.get(tokens[0])
  if (single != null) {
    if (single < 1 || single > count) return { kind: 'out_of_range', number: single }
    return multi ? { kind: 'options', indexes: [single - 1] } : { kind: 'option', index: single - 1 }
  }

  // A list of numbers for multi-select steps.
  const listTokens = tokens.filter(t => !LIST_JOINERS.has(t))
  if (listTokens.length >= 2 && listTokens.every(t => tokenNumber(t, count) != null)) {
    const nums = listTokens.map(t => tokenNumber(t, count))
    const bad = nums.find(n => n < 1 || n > count)
    if (!multi) return null // "1 und 3" in a single-choice question is not a choice; keep it as text
    if (bad != null) return { kind: 'out_of_range', number: bad }
    return { kind: 'options', indexes: [...new Set(nums.map(n => n - 1))].sort((x, y) => x - y) }
  }

  // "2 – nur inaktive" (number plus the start of its label) is still option 2.
  const numbered = /^\s*(\d{1,2})\s*[.):·\-–—]\s*(.+)$/su.exec(raw)
  if (numbered) {
    const n = Number(numbered[1])
    const rest = foldText(numbered[2])
    if (n >= 1 && n <= count && rest.length >= 3) {
      const forms = optionForms(options[n - 1])
      if (forms.some(f => f.startsWith(rest) || similarity(rest, f) >= FUZZY_THRESHOLD)) {
        return multi ? { kind: 'options', indexes: [n - 1] } : { kind: 'option', index: n - 1 }
      }
    }
    return null
  }

  // Exactly an option's text (also single letters like "A"), then fuzzy. Must be unique:
  // two options both ≥ 0.85 is no clear choice.
  const exact = options.map((o, i) => [optionForms(o).includes(folded), i]).filter(([hit]) => hit)
  if (exact.length === 1) return multi ? { kind: 'options', indexes: [exact[0][1]] } : { kind: 'option', index: exact[0][1] }
  if (exact.length > 1 || folded.length < 2) return null
  const scores = options.map(o => Math.max(0, ...optionForms(o).map(f => similarity(folded, f))))
  const hits = scores.map((s, i) => [s, i]).filter(([s]) => s >= FUZZY_THRESHOLD)
  if (hits.length === 1) {
    const index = hits[0][1]
    return multi ? { kind: 'options', indexes: [index] } : { kind: 'option', index }
  }
  return null
}

// ─── Soft questions (5.6) ────────────────────────────────────────────────────────────────────

// Generic offers at the end of a turn are not questions the user must answer.
const OFFER_PATTERNS = [
  /\b(soll|kann|darf) ich (dir )?(sonst )?(noch )?(etwas|was|irgendetwas|irgendwas|weiteres|mehr)\b/,
  /\bkann ich (dir )?(sonst )?(noch )?(irgendwie )?(weiter )?(helfen|behilflich)/,
  /\b(brauchst|benoetigst) du (sonst )?(noch )?(etwas|was|irgendwas|hilfe|weitere)/,
  /\bwas kann ich (sonst )?(noch )?(fuer dich )?tun\b/,
  /\b(gib|sag) (mir )?(gerne )?bescheid,? (wenn|falls)\b/,
  /\b(falls|wenn) du (noch )?(etwas|was|weitere|fragen|aenderungen|anpassungen|wuensche)\b/,
  /\bnoch (etwas|was) (anderes|anpassen|aendern|tun|machen)\b/,
  /\blet me know if\b/,
  /\banything else\b/,
  /\bis there anything\b/,
  /\bfeel free to\b/,
  /\bhappy to help\b/,
  /\b(can|may|could) i help (you )?(with )?(anything|something) ?(else)?\b/,
  /\bdo you need (anything|any|something) ?(else|more|further)?\b/,
  /\b(want|would you like) me to (make|do|change) (any|anything) ?(other|else|further|more)?\b/,
  /\bif you (have|need|want) (any )?(further|more|other)? ?(questions|changes|help)\b/,
]
// Without a "?" only an explicit request counts as a question.
const ASK_PATTERNS = [
  /\bbitte (bestaetige|entscheide|waehle|antworte|sag mir|gib mir bescheid ob|gib mir bescheid welche)\b/,
  /\b(sag|gib) mir (bitte )?bescheid,? (ob|welche|welcher|welches|wie)\b/,
  /\bplease (confirm|choose|decide|pick|let me know (which|whether|if you want|how))\b/,
  /\blet me know (which|whether|how)\b/,
]

/**
 * Does the last visible agent message end a turn with a real question (soft question)?
 * Only the last paragraph is read: an early question followed by a summary was answered or
 * dropped by the agent itself. Generic offers ("Soll ich noch etwas anpassen?", "Let me know if
 * …") do not count.
 * @param {string} text
 * @returns {{soft:boolean, question:string|null}}
 */
export function classifySoftQuestion(text) {
  const src = String(text ?? '').replace(/```[\s\S]*?```/g, ' ').trim()
  if (!src) return { soft: false, question: null }
  const paragraphs = src.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean)
  const tail = (paragraphs.at(-1) ?? '').slice(-800)
  const sentences = tail
    .split(/(?<=[.!?？])\s+|\n+/)
    .map(s => s.replace(/^[\s>*_\-•\d.)]+/, '').replace(/[\s*_`"“”„')\]\p{Extended_Pictographic}️]+$/u, '').trim())
    .filter(Boolean)
  let found = null
  for (const s of sentences) {
    const f = foldText(s)
    const isQuestion = /[?？]$/.test(s) || ASK_PATTERNS.some(re => re.test(f))
    if (!isQuestion) continue
    if (OFFER_PATTERNS.some(re => re.test(f))) continue
    found = s
  }
  return { soft: found != null, question: found }
}

// ─── Commands (5.2 level 6, 4.4) ─────────────────────────────────────────────────────────────

const COMMAND_ALIASES = {
  start: ['start', null],
  hilfe: ['help', 'de'], help: ['help', 'en'],
  status: ['status', null],
  threads: ['threads', null],
  stopp: ['stop', 'de'], stop: ['stop', 'en'],
  stumm: ['mute', 'de'], mute: ['mute', 'en'],
  sperren: ['lock', 'de'], lock: ['lock', 'en'],
  neu: ['new', 'de'], new: ['new', 'en'],
}

/**
 * Detects a bot command at the start of the text. Both alias sets always work (4.4). A path
 * like "/usr/bin" is not a command; "/foo" is (unknown commands are answered, never relayed).
 * @param {string} text
 * @returns {{name:string, args:string, lang:'de'|'en'|null, raw:string}|null}
 */
export function parseCommand(text) {
  const m = /^\/([A-Za-z0-9_]{1,32})(?:@([A-Za-z0-9_]{3,64}))?(?=$|[\s.,!?;:])([\s\S]*)$/.exec(String(text ?? '').trim())
  if (!m) return null
  const raw = m[1].toLowerCase()
  const args = m[3].replace(/^[\s.,!?;:]+/, '').trim()
  const alias = COMMAND_ALIASES[raw]
  if (!alias) return { name: 'unknown', args, lang: null, raw }
  return { name: alias[0], args, lang: /** @type {'de'|'en'|null} */ (alias[1]), raw }
}

// ─── Prefixes (5.2 level 5) ──────────────────────────────────────────────────────────────────

/**
 * "#K7 mach weiter" / "@webshop mach weiter". The prefix is removed before sending.
 * Only syntactically valid handles count ("#1A", "#ok" are ordinary text).
 * @param {string} text
 * @returns {{type:'handle', handle:string, rest:string}|{type:'project', alias:string, rest:string}|null}
 */
export function parsePrefix(text) {
  const s = String(text ?? '')
  const h = /^\s*#([A-Za-z0-9]{2})(?=$|[\s:,.;!?\-–—])[\s:,.;!?\-–—]*([\s\S]*)$/u.exec(s)
  if (h) {
    const handle = h[1].toUpperCase()
    if ([...handle].every(c => HANDLE_ALPHABET.includes(c))) return { type: 'handle', handle, rest: h[2].trim() }
    return null
  }
  const p = /^\s*@([\p{L}\p{N}_.\-]{2,64})(?=$|[\s:,;!?])[\s:,;!?\-–—]*([\s\S]*)$/u.exec(s)
  if (p) return { type: 'project', alias: p[1], rest: p[2].trim() }
  return null
}

/** The last "#K7" in a bot message (the footer), for level 3b. */
export function findFooterHandle(text) {
  const re = /#([A-HJKMNP-Z2-9]{2})(?![A-Za-z0-9])/g
  let last = null
  for (const m of String(text ?? '').matchAll(re)) last = m[1]
  return last
}

// ─── Callback data (contract: `v1|<kind>|<cardId>|<choice>` ≤ 64 bytes) ──────────────────────

/**
 * Same format as render.mjs's codec; parsed here so the router stays dependency-free. Anything
 * not matching exactly is null, which the cascade treats as a stale card (fail closed).
 * @param {unknown} data
 * @returns {{kind:string, cardId:string, choice:string}|null}
 */
export function parseCallbackData(data) {
  if (typeof data !== 'string' || !data) return null
  if (Buffer.byteLength(data, 'utf8') > 64) return null
  const parts = data.split('|')
  if (parts.length !== 4 || parts[0] !== 'v1') return null
  const [, kind, cardId, choice] = parts
  if (!kind || !cardId) return null
  return { kind, cardId, choice }
}

// ─── Content (5.1 rules 3, 7, 8) ─────────────────────────────────────────────────────────────

const MEDIA_FIELDS = ['photo', 'document', 'video', 'audio', 'voice', 'video_note', 'animation']
const UNSUPPORTED_FIELDS = ['poll', 'dice', 'game', 'story', 'invoice', 'successful_payment', 'giveaway', 'giveaway_winners', 'paid_media', 'checklist']
const SERVICE_FIELDS = [
  'new_chat_members', 'left_chat_member', 'new_chat_title', 'new_chat_photo', 'delete_chat_photo',
  'group_chat_created', 'supergroup_chat_created', 'channel_chat_created', 'pinned_message',
  'message_auto_delete_timer_changed', 'migrate_to_chat_id', 'migrate_from_chat_id',
  'forum_topic_created', 'forum_topic_edited', 'forum_topic_closed', 'forum_topic_reopened',
  'general_forum_topic_hidden', 'general_forum_topic_unhidden', 'write_access_allowed',
  'users_shared', 'chat_shared', 'connected_website', 'video_chat_started', 'video_chat_ended',
  'video_chat_scheduled', 'video_chat_participants_invited', 'web_app_data', 'boost_added',
  'chat_background_set', 'proximity_alert_triggered', 'refunded_payment',
]

function forwardName(msg) {
  const o = msg.forward_origin
  if (o) {
    if (o.type === 'user') return [o.sender_user?.first_name, o.sender_user?.last_name].filter(Boolean).join(' ') || 'unbekannt'
    if (o.type === 'hidden_user') return o.sender_user_name || 'unbekannt'
    if (o.type === 'chat') return o.sender_chat?.title || 'unbekannt'
    if (o.type === 'channel') return o.chat?.title || 'unbekannt'
    return 'unbekannt'
  }
  if (msg.forward_from) return [msg.forward_from.first_name, msg.forward_from.last_name].filter(Boolean).join(' ')
  if (msg.forward_from_chat) return msg.forward_from_chat.title || 'unbekannt'
  if (msg.forward_sender_name) return msg.forward_sender_name
  return null
}

/**
 * Normalizes one Telegram message into what routing and delivery need. Media are referenced
 * by file_id only; downloading happens later and only after the owner check.
 * @param {any} msg Telegram Message
 * @returns {Content}
 */
export function extractContent(msg) {
  const forwardedFrom = forwardName(msg)
  /** @type {Content} */
  const c = {
    messageId: msg.message_id,
    date: (msg.date ?? 0) * 1000,
    topicId: msg.message_thread_id ?? null,
    kind: 'empty',
    text: '',
    authored: forwardedFrom == null,
    media: [],
    voice: false,
    forwarded: forwardedFrom == null ? null : { from: forwardedFrom },
    quote: msg.quote?.text ?? null,
    mediaGroupId: msg.media_group_id ?? null,
    what: null,
  }
  const text = msg.text ?? msg.caption ?? ''
  for (const field of MEDIA_FIELDS) {
    const v = msg[field]
    if (!v) continue
    // Photos come in several sizes; the last one is the largest.
    const f = Array.isArray(v) ? v.at(-1) : v
    if (!f?.file_id) continue
    c.media.push({
      type: field, file_id: f.file_id, file_unique_id: f.file_unique_id,
      file_name: f.file_name, mime_type: f.mime_type, file_size: f.file_size, duration: f.duration,
      // Already downloaded to transcribe it: delivery moves this file instead of loading it again.
      ...(typeof f.void_path === 'string' && f.void_path ? { local_path: f.void_path } : {}),
    })
    if (field === 'voice') {
      c.voice = true
      if (f.void_handled) c.voiceHandled = true
    }
  }
  if (c.media.length) {
    c.kind = 'media'
    const said = typeof msg.void_transcript === 'string' ? msg.void_transcript.trim() : ''
    if (said) c.transcript = said
    c.text = text || said
    return c
  }
  if (msg.location || msg.venue) {
    // Phase 1: a location goes to the agent as a small text block (5.10).
    const loc = msg.venue?.location ?? msg.location
    const lines = []
    if (msg.venue) lines.push(`📍 ${msg.venue.title}${msg.venue.address ? ', ' + msg.venue.address : ''}`)
    lines.push(`📍 ${loc.latitude}, ${loc.longitude}`)
    c.kind = 'location'
    c.text = lines.join('\n')
    return c
  }
  if (msg.contact) {
    const k = msg.contact
    c.kind = 'contact'
    c.text = `👤 ${[k.first_name, k.last_name].filter(Boolean).join(' ')}${k.phone_number ? ' · ' + k.phone_number : ''}`
    return c
  }
  if (msg.sticker) { c.kind = 'sticker'; c.what = 'sticker'; c.text = msg.sticker.emoji ?? ''; return c }
  const unsupported = UNSUPPORTED_FIELDS.find(f => msg[f] != null)
  if (unsupported) { c.kind = 'unsupported'; c.what = unsupported; return c }
  const service = SERVICE_FIELDS.find(f => msg[f] != null)
  if (service && !text) { c.kind = 'service'; c.what = service; return c }
  if (text.trim()) { c.kind = 'text'; c.text = text; return c }
  c.kind = 'empty'
  return c
}

/** Text the user wrote themselves and that has no attachment: only this may be a yes/no, option, command or prefix. */
function plainAuthoredText(content) {
  return content && content.authored && !content.media.length && content.kind === 'text' ? content.text : null
}

// ─── Request classes ─────────────────────────────────────────────────────────────────────────

/**
 * @param {RequestRow} req
 * @returns {'approval'|'question'|'plan'|'soft'|'secret'}
 */
export function requestClass(req) {
  if (!req) return 'approval'
  if (req.user_only || req.source === 'secret' || req.kind === 'secret') return 'secret'
  if (req.source === 'plan' || req.kind === 'plan') return 'plan'
  if (req.source === 'soft' || req.kind === 'soft') return 'soft'
  if (req.kind === 'user_input' || req.kind === 'telegram_ask' || req.source === 'mcp_ask' || req.source === 'user_input') return 'question'
  // command / file-read / file-change / permission / mcp-elicitation / dynamic_tool_call / auth_refresh:
  // all of them only by button (never inferred), so they share the approval rules.
  return 'approval'
}

/** @param {RequestRow} req @param {number} now */
export function isRequestOpen(req, now) {
  return !!req && req.state === 'open' && (req.expires_at == null || req.expires_at > now)
}

/** Why a request no longer takes answers; drives the wording of the confirmation. */
function closedReason(req, now) {
  if (req.state === 'open' && req.expires_at != null && req.expires_at <= now) return 'expired'
  switch (req.state) {
    case 'resolved':
      if (req.resolved_by === 'telegram') return 'already_answered'
      if (req.resolved_by === 'timeout') return 'expired'
      return 'answered_elsewhere'
    case 'claiming': return 'already_answered'
    case 'expired': return 'expired'
    case 'cancelled': return 'run_ended'
    case 'superseded': return 'superseded'
    default: return 'not_open'
  }
}

function stepsOf(req) {
  const steps = parseJson(req.steps_json, [])
  return Array.isArray(steps) ? steps : []
}

function allowedDecisions(req) {
  const list = parseJson(req.allowed_decisions_json, null)
  return Array.isArray(list) ? list : ['accept', 'decline']
}

// ─── Snapshot view ───────────────────────────────────────────────────────────────────────────

/** Precomputes the indexes the cascade needs from a snapshot. */
function view(snapshot) {
  const now = snapshot.now
  const threads = new Map()
  const byHandle = new Map()
  for (const t of snapshot.handles ?? []) {
    threads.set(t.thread_id, t)
    if (t.handle) byHandle.set(String(t.handle).toUpperCase(), t)
  }
  const open = (snapshot.openRequests ?? []).filter(r => isRequestOpen(r, now))
  const active = (snapshot.pendingInputs ?? []).filter(p => isPendingActive(p, now))
  return {
    s: snapshot,
    now,
    threads,
    byHandle,
    open,
    active,
    request(id) {
      if (id == null) return null
      return look(snapshot.requestById, id) ?? (snapshot.openRequests ?? []).find(r => r.id === id) ?? null
    },
    sent(mid) { return look(snapshot.sentIndex, mid) },
    inbound(mid) { return look(snapshot.inboundIndex, mid) },
    focusThread() {
      const f = snapshot.focus
      return f && f.thread_id && now - f.set_at <= FOCUS_TTL_MS ? f.thread_id : null
    },
  }
}

const ACTIVE_PENDING = { hold: 'holding', parked: 'parked', capture: 'armed' }

/** @param {PendingInput} p @param {number} now */
export function isPendingActive(p, now) {
  if (!p || ACTIVE_PENDING[p.kind] !== p.state) return false
  return p.expires_at == null || p.expires_at > now
}

function threadUsable(t) {
  return !!t && !t.deleted
}

// ─── Result builders ─────────────────────────────────────────────────────────────────────────

/** @returns {RouteResult} */
function result(level, target, extra = {}) {
  return { level, target, holdMs: 0, ...extra }
}

function ignore(level, reason, extra = {}) {
  return result(level, { kind: 'ignore', reason, ...extra })
}

const CONFIRM_OPTIONS = {
  archived: ['restore_send', 'new_thread', 'discard'],
  approval_pending: ['deny_with_note', 'send_after', 'discard'],
}

function confirm(level, reason, threadId, extra = {}, content) {
  return result(level, {
    kind: 'confirm', reason, threadId,
    options: CONFIRM_OPTIONS[reason] ?? ['send', 'discard'],
    ...extra,
  }, { content })
}

const BADGES = { question: '❓', soft: '❓', approval: '🔐', plan: '📋', secret: '🔑' }

/**
 * Builds the picker (level 10): focus first, then threads with open requests (newest request
 * first), then the rest by last activity. Deleted and archived threads never appear.
 */
function picker(v, level, reason, content, { exclude = [], only = null, projectId = null, preselect, pendingInputId, collective = false } = {}) {
  const excluded = new Set(exclude)
  const allowed = only ? new Set(only) : null
  const focus = v.focusThread()
  const openByThread = new Map()
  for (const r of [...v.open].sort((a, b) => b.created_at - a.created_at)) {
    if (!openByThread.has(r.thread_id)) openByThread.set(r.thread_id, r)
  }
  const activity = t => Math.max(t.last_activity_at ?? 0, t.last_in_at ?? 0, t.last_loud_out_at ?? 0)
  const list = [...v.threads.values()]
    .filter(t => !t.deleted && !t.archived && !excluded.has(t.thread_id) && (!allowed || allowed.has(t.thread_id)) && (projectId == null || t.project_id === projectId))
    .map(t => {
      const req = openByThread.get(t.thread_id) ?? null
      const group = t.thread_id === focus ? 0 : req ? 1 : 2
      const key = group === 1 ? req.created_at : activity(t)
      const badge = req ? BADGES[requestClass(req)] : LIVE_STATUSES.has(t.status) ? '▶' : '✓'
      return { group, key, c: { threadId: t.thread_id, handle: t.handle, badge, requestId: req ? req.id : null } }
    })
    .sort((a, b) => a.group - b.group || b.key - a.key)
    .map(x => x.c)

  // Preselect: focus, else a thread with an open soft question (it asked, just too long ago).
  let pre = preselect ?? null
  if (pre == null && focus && list.some(c => c.threadId === focus)) pre = focus
  if (pre == null) {
    const soft = v.open
      .filter(r => requestClass(r) === 'soft' && v.now - r.created_at <= SOFT_QUESTION_MAX_AGE_MS)
      .sort((a, b) => b.created_at - a.created_at)[0]
    if (soft && list.some(c => c.threadId === soft.thread_id)) pre = soft.thread_id
  }
  return result(level, {
    kind: 'picker', reason, candidates: list, preselect: pre,
    pendingInputId: pendingInputId ?? undefined, collective, projectFilter: projectId,
  }, { content })
}

// ─── Inside one thread (5.7) ─────────────────────────────────────────────────────────────────

/**
 * Turns "this content is for thread T" (optionally "for request R, reached via its card") into
 * a concrete target, applying 5.7 and the fixed rules. Exported so the service can reuse it when
 * the user picks a thread in the picker (via 'picker').
 *
 * @param {RouterSnapshot} snapshot
 * @param {string} threadId
 * @param {Content} content
 * @param {Object} [opts]
 * @param {'2'|'3'|'3b'|'3c'|'5'|'7'|'picker'} [opts.via]
 * @param {RequestRow|null} [opts.request]   the request whose card / ForceReply was answered
 * @param {boolean} [opts.onCard]            self-chosen swipe reply on the request's own card (K6 b)
 * @param {'answer'|'deny_note'|'revise'|null} [opts.captureMode]
 * @returns {RouteResult}
 */
export function routeToThread(snapshot, threadId, content, opts = {}) {
  return inThread(view(snapshot), threadId, content, opts)
}

function inThread(v, threadId, content, { via = 'picker', request = null, onCard = false, captureMode = null } = {}) {
  const level = via === 'picker' ? '10' : via
  const thread = v.threads.get(threadId)
  if (!threadUsable(thread)) return picker(v, level, 'deleted', content, { exclude: [threadId] })
  const text = plainAuthoredText(content)
  const yn = text != null ? yesNo(text) : null
  // Arrow receipts for routes the user did not make by replying to this thread's message.
  const arrow = via === '5' || via === '3b' || via === '3c'
    ? { style: /** @type {const} */ ('arrow'), reason: `level_${via}`, threadId }
    : undefined

  // A specific request was addressed (its card, or its ForceReply).
  if (request) {
    const cls = requestClass(request)
    if (cls === 'secret') return ignore(level, 'secret_at_pc', { threadId, requestId: request.id })
    if (cls === 'soft') {
      // A soft question is just conversation; once it ended, replying to the card is a new message (5.10).
      return deliverToThread(v, level, thread, content, isRequestOpen(request, v.now) ? request.id : null, arrow)
    }
    if (!isRequestOpen(request, v.now)) {
      // Never send automatically into a closed request (5.2 fixed rule); ask instead.
      return confirm(level, closedReason(request, v.now), threadId, { requestId: request.id, requestClass: cls }, content)
    }
    if (thread.archived) return confirm(level, 'archived', threadId, { requestId: request.id }, content)
    return answerRequest(v, level, thread, request, content, { onCard, captureMode, receipt: arrow })
  }

  if (thread.archived) return confirm(level, 'archived', threadId, {}, content)

  const open = v.open.filter(r => r.thread_id === threadId)
  if (thread.user_only_pending || open.some(r => requestClass(r) === 'secret')) {
    // Never relay anything while a secret is requested: the user may be typing it into Telegram.
    return ignore(level, 'secret_at_pc', { threadId })
  }

  const decisions = open.filter(r => ['approval', 'plan'].includes(requestClass(r))).sort((a, b) => b.created_at - a.created_at)
  // K6: a yes/no (or "umsetzen" for a plan) that did not answer exactly this card only brings the card back.
  const decisive = decisions.find(r => yn || (requestClass(r) === 'plan' && text != null && isPlanAccept(text)))
  if (decisive) {
    return result(level, { kind: 'reshow', requestId: decisive.id, threadId, reason: 'yes_no_needs_card' }, { content })
  }

  const questions = open.filter(r => requestClass(r) === 'question').sort((a, b) => a.created_at - b.created_at)
  if (questions.length) {
    const q = questions[0]
    // An indirect route (old card, own message) must not pick an option of a question it never saw.
    if ((via === '3b' || via === '3c') && text != null && looksLikeAnswer(text, q)) {
      return result(level, { kind: 'reshow', requestId: q.id, threadId, reason: 'which_answer' }, { content })
    }
    const r = answerRequest(v, level, thread, q, content, { receipt: arrow })
    // Two open questions in one thread: free text answers the oldest, and the receipt says so (5.2).
    if (questions.length > 1 && r.target.kind === 'request') {
      r.receipt = { style: r.receipt?.style ?? 'arrow', reason: 'oldest_question', threadId, requestId: q.id }
    }
    return r
  }

  const approval = decisions.find(r => requestClass(r) === 'approval')
  if (approval) return confirm(level, 'approval_pending', threadId, { requestId: approval.id, requestClass: 'approval' }, content)

  const plan = decisions.find(r => requestClass(r) === 'plan')
  if (plan) {
    return result(level, { kind: 'request', threadId, requestId: plan.id, choice: { type: 'plan_revise', text: content.text } }, { content, receipt: arrow })
  }

  const soft = open.filter(r => requestClass(r) === 'soft').sort((a, b) => b.created_at - a.created_at)[0]
  return deliverToThread(v, level, thread, content, soft ? soft.id : null, arrow)
}

function deliverToThread(v, level, thread, content, softRequestId, receipt) {
  const delivery = LIVE_STATUSES.has(thread.status) ? (thread.can_steer ? 'steer' : 'queue') : 'start'
  return result(level, {
    kind: 'thread', threadId: thread.thread_id, delivery,
    ...(softRequestId ? { requestId: softRequestId } : {}),
  }, { content, ...(receipt ? { receipt } : {}) })
}

/** Would this text be read as an answer (number, yes/no, option text) to this question? */
function looksLikeAnswer(text, q) {
  if (yesNo(text)) return true
  const steps = stepsOf(q)
  const step = steps[q.step_index ?? 0]
  if (step?.options?.length) return matchOption(text, step.options, { multi: !!step.multiSelect }) != null
  return false
}

/** Applies one piece of content to one open request (5.7 "Thread hat offene Anfrage"). */
function answerRequest(v, level, thread, req, content, { onCard = false, captureMode = null, receipt } = {}) {
  const cls = requestClass(req)
  const threadId = thread.thread_id
  const text = plainAuthoredText(content)
  const base = { kind: /** @type {const} */ ('request'), threadId, requestId: req.id }

  if (cls === 'approval') {
    if (captureMode === 'deny_note') {
      // "Ablehnen + Notiz": the typed text is the note of a decline.
      return result(level, { ...base, choice: { type: 'decision', decision: 'decline', note: content.text } }, { content })
    }
    const yn = text != null ? yesNo(text) : null
    if (yn && onCard) {
      if (yn === 'yes') {
        const allowed = allowedDecisions(req)
        if (!allowed.includes('accept') || Number(req.redacted) || v.s.pinRequired) {
          return result(level, { kind: 'reshow', requestId: req.id, threadId, reason: 'decide_at_pc' }, { content })
        }
      }
      // K6 c: still 5 s with undo, even on the card itself.
      return result(level, { ...base, choice: { type: 'decision', decision: yn === 'yes' ? 'accept' : 'decline' } }, {
        content, holdMs: HOLD_MS, receipt: { style: 'hold', reason: 'approval_text', threadId, requestId: req.id },
      })
    }
    if (yn) return result(level, { kind: 'reshow', requestId: req.id, threadId, reason: 'yes_no_needs_card' }, { content })
    return confirm(level, 'approval_pending', threadId, { requestId: req.id, requestClass: 'approval' }, content)
  }

  if (cls === 'plan') {
    if (captureMode !== 'revise' && text != null && isPlanAccept(text)) {
      if (!onCard) return result(level, { kind: 'reshow', requestId: req.id, threadId, reason: 'yes_no_needs_card' }, { content })
      // Accepting starts implementation, so it gets the same think time as an approval.
      return result(level, { ...base, choice: { type: 'plan_accept' } }, {
        content, holdMs: HOLD_MS, receipt: { style: 'hold', reason: 'plan_accept', threadId, requestId: req.id },
      })
    }
    return result(level, { ...base, choice: { type: 'plan_revise', text: content.text } }, { content, ...(receipt ? { receipt } : {}) })
  }

  // Question (also multi-step: the answer is for the current step).
  const steps = stepsOf(req)
  const stepIndex = Math.min(Math.max(0, req.step_index ?? 0), Math.max(0, steps.length - 1))
  const step = steps[stepIndex] ?? null
  const questionId = step?.id ?? null
  const extra = { content, ...(receipt ? { receipt } : {}) }
  if (step?.options?.length && text != null && captureMode !== 'answer') {
    const m = matchOption(text, step.options, { multi: !!step.multiSelect })
    if (m?.kind === 'option') return result(level, { ...base, choice: { type: 'option', stepIndex, questionId, index: m.index } }, extra)
    if (m?.kind === 'options') return result(level, { ...base, choice: { type: 'options', stepIndex, questionId, indexes: m.indexes } }, extra)
    if (m?.kind === 'out_of_range') return result(level, { kind: 'reshow', requestId: req.id, threadId, reason: 'needs_option' }, { content })
  }
  const customAllowed = step?.allowCustomAnswer !== false && !(req.text_answerable === 0 || req.text_answerable === false)
  if (!customAllowed || (!content.text && !content.media.length)) {
    return result(level, { kind: 'reshow', requestId: req.id, threadId, reason: 'needs_option' }, { content })
  }
  return result(level, { ...base, choice: { type: 'text', stepIndex: step ? stepIndex : null, questionId, text: content.text } }, extra)
}

// ─── The cascade ─────────────────────────────────────────────────────────────────────────────

/**
 * Routes one Telegram update.
 * @param {any} update Telegram Update
 * @param {RouterSnapshot} snapshot
 * @returns {RouteResult}
 */
export function route(update, snapshot) {
  const v = view(snapshot)
  if (update?.callback_query) return routeCallback(v, update.callback_query)
  if (update?.message) return routeMessage(v, update.message, false)
  if (update?.edited_message) return routeMessage(v, update.edited_message, true)
  if (update?.my_chat_member) {
    // Blocked/unblocked by the owner, or added to a group (leave it): the service acts on the status.
    const m = update.my_chat_member
    return ignore('pre', 'membership', { chatId: m.chat?.id, chatType: m.chat?.type, status: m.new_chat_member?.status, fromId: m.from?.id })
  }
  return ignore('pre', 'unsupported_update')
}

/** 5.1 rule 1: only the owner, only in the private chat. Returns a result when the gate blocks. */
function gate(v, from, chat) {
  const owner = v.s.owner
  if (chat && chat.type !== 'private') return ignore('pre', 'group', { chatId: chat.id, chatType: chat.type, fromId: from?.id })
  if (!owner || !from || from.id !== owner.user_id || !chat || chat.id !== owner.chat_id) {
    return result('pre', { kind: 'stranger', fromId: from?.id, chatId: chat?.id, chatType: chat?.type, reason: owner ? 'not_owner' : 'unpaired' })
  }
  if (v.s.locked) return ignore('pre', 'locked')
  return null
}

/** Level 1: a button tap. It must come from the message that carries the card. */
function routeCallback(v, cb) {
  const msg = cb.message
  if (!msg) {
    // Buttons on inline-mode messages carry no chat; we never send those, so it is no card of ours.
    const owner = v.s.owner
    if (owner && cb.from?.id === owner.user_id) return v.s.locked ? ignore('pre', 'locked') : ignore('1', 'stale_card')
    return result('pre', { kind: 'stranger', fromId: cb.from?.id, reason: 'callback_not_owner' })
  }
  const blocked = gate(v, cb.from, msg?.chat)
  if (blocked) {
    if (blocked.target.kind === 'stranger') blocked.target.reason = 'callback_not_owner'
    return blocked
  }
  const data = parseCallbackData(cb.data)
  // An InaccessibleMessage (date 0) or unknown data cannot be matched to a card: fail closed.
  if (!data || !msg.message_id || msg.date === 0) return ignore('1', 'stale_card')
  const mid = msg.message_id
  const sent = v.sent(mid)

  const req = v.request(data.cardId)
  if (req && (req.card_message_id === mid || (sent && sent.request_id === req.id && ['card', 'force_reply'].includes(sent.kind)))) {
    if (!isRequestOpen(req, v.now)) {
      return ignore('1', 'already_resolved', { threadId: req.thread_id, requestId: req.id, requestClass: requestClass(req) })
    }
    return result('1', {
      kind: 'request', threadId: req.thread_id, requestId: req.id,
      choice: { type: 'button', cardKind: data.kind, value: data.choice },
    })
  }

  const pending = (v.s.pendingInputs ?? []).find(p => p.id === data.cardId)
  if (pending && [pending.receipt_mid, pending.picker_mid].includes(mid)) {
    if (!isPendingActive(pending, v.now)) return ignore('1', 'stale_card', { pendingInputId: pending.id })
    const kind = pending.kind === 'hold' ? 'hold' : pending.kind === 'parked' ? 'picker' : null
    if (!kind) return ignore('1', 'stale_card', { pendingInputId: pending.id })
    return result('1', { kind, pendingInputId: pending.id, choice: { type: 'button', cardKind: data.kind, value: data.choice } })
  }

  if (sent && !req) {
    // Buttons on other known bot messages (Fertig card, overview, receipts after commit):
    // handled by the command layer, scoped to that message's thread.
    return result('1', {
      kind: 'command', threadId: sent.thread_id ?? undefined,
      command: { name: 'callback', args: '', lang: null, raw: cb.data, cardKind: data.kind, cardId: data.cardId, value: data.choice },
    })
  }
  return ignore('1', 'stale_card')
}

function isBacklog(v, content) {
  if (v.now - content.date > STALE_MS) return true
  return v.s.onlineSince != null && content.date < v.s.onlineSince
}

/** A reply that Telegram adds implicitly in topics (to the topic's creation message) is no reply. */
function realReply(msg) {
  const r = msg.reply_to_message
  if (!r) return null
  if (r.forum_topic_created || (msg.message_thread_id != null && r.message_id === msg.message_thread_id)) return null
  return r
}

function routeMessage(v, msg, edited) {
  const blocked = gate(v, msg.from, msg.chat)
  if (blocked) return blocked
  const content = extractContent(msg)

  if (edited) return routeEdit(v, msg, content)

  // 5.1 rule 8: every kind of message gets a reaction; these cannot go to an agent in Phase 1.
  if (content.kind === 'service') return ignore('pre', 'service', { what: content.what })
  if (content.kind === 'sticker' || content.kind === 'unsupported') return result('pre', { kind: 'ignore', reason: 'unsupported', what: content.what ?? content.kind }, { content })
  if (content.kind === 'empty') return ignore('pre', 'empty')

  // 5.1 rule 5: the same text twice within 5 s is a double send.
  if (content.kind === 'text' && isDuplicate(v, msg, content)) return ignore('pre', 'duplicate')

  const authored = plainAuthoredText(content)
  const reply = realReply(msg)
  const capture = activeCapture(v)

  // Level 6 first in practice: a command never goes to an agent, also not as a reply or
  // into a ForceReply capture (a command cancels the capture, 5.2 level 2).
  const command = authored != null ? parseCommand(authored) : null
  // Level 4: in the tab view (forum topics) a message in a thread's tab belongs to that thread.
  const topic = topicThread(v, msg)
  if (command) {
    const ctx = reply ? replyThread(v, reply) : null
    let threadId = ctx ?? topic ?? undefined
    if (!threadId && command.args) {
      const p = parsePrefix(command.args) ?? parsePrefix('#' + command.args)
      if (p?.type === 'handle' && v.byHandle.has(p.handle)) threadId = v.byHandle.get(p.handle).thread_id
    }
    return result('6', { kind: 'command', command, threadId, ...(capture ? { cancelCaptureId: capture.id } : {}) }, { content })
  }

  // Level 2 / 3 / 3b / 3c: replies.
  if (reply) {
    const r = routeReply(v, msg, reply, content, capture)
    if (r) return r
  }

  // Level 5 prefix (only for known handles/projects) beats a capture the user did not reply to;
  // an unknown "#XY" while a capture is armed is just text for the capture.
  const prefix = authored != null ? parsePrefix(authored) : null
  const pre = prefix ? routePrefix(v, prefix, content) : null
  if (pre && (pre.known || !capture)) return pre.result
  if (capture && !reply) return routeCapture(v, capture, content)

  // Level 4: the tab says which thread is meant, so the message goes there at once, like a reply to its card.
  if (topic) return inThread(v, topic, content, { via: '4' })

  const hold = latest(v.active.filter(p => p.kind === 'hold' && p.hold_mode !== 'decision'), p => p.commit_at ?? 0)
  const park = latest(v.active.filter(p => p.kind === 'parked'), p => p.updated_at ?? p.created_at ?? 0)
  const parkFresh = park && v.now - (park.updated_at ?? park.created_at ?? 0) <= PARK_JOIN_WINDOW_MS

  // Fixed rule: messages from the offline time or older than 10 min are never inferred.
  if (isBacklog(v, content)) {
    return picker(v, '10', 'backlog', content, { collective: true, pendingInputId: park ? park.id : undefined })
  }

  // K6: a "ja" while any approval or plan is open anywhere only brings that card back. This runs
  // before joining a waiting bundle, so a bare "ja" can never slip into another thread's answer.
  if (authored != null && yesNo(authored)) {
    const decisions = v.open
      .filter(r => ['approval', 'plan'].includes(requestClass(r)) && threadUsable(v.threads.get(r.thread_id)))
      .sort((a, b) => b.created_at - a.created_at)
    if (decisions.length) {
      return result('7', {
        kind: 'reshow', requestId: decisions[0].id, threadId: decisions[0].thread_id,
        reason: 'yes_no_needs_card', requestIds: decisions.map(r => r.id),
      }, { content })
    }
  }

  // Follow-up messages join the bundle that is already waiting (5.5).
  if (hold) return result('pre', { kind: 'hold', pendingInputId: hold.id, restartTimer: !hold.restarted }, { content })
  if (parkFresh) return picker(v, '10', 'join', content, { pendingInputId: park.id })

  // The conversation partner: whoever spoke last, or whom the user wrote to last, gets the message, as in an
  // ordinary chat. When two threads spoke within two minutes of each other the picker asks, offering just those.
  const partner = partnerOf(v)
  if (partner?.clash.length) {
    return picker(v, '10', 'clash', content, { only: [partner.threadId, ...partner.clash], preselect: partner.threadId })
  }
  if (partner) {
    if (v.s.alwaysAsk) return picker(v, '10', 'always_ask', content, { preselect: partner.threadId })
    const r = inThread(v, partner.threadId, content, { via: '7' })
    if (r.target.kind === 'request' || r.target.kind === 'thread') {
      r.holdMs = HOLD_MS
      // The receipt names the reason when it says more than "you were talking to it": the only open question.
      const cands = levelSevenCandidates(v)
      const only = r.target.kind === 'request' && cands.length > 0 && cands.every(c => c.thread_id === partner.threadId)
      const reason = r.receipt?.reason === 'oldest_question' ? 'oldest_question'
        : only ? (cands.every(c => requestClass(c) === 'soft') ? 'only_soft_question' : 'only_open_question') : 'partner'
      r.receipt = { style: 'hold', reason, threadId: partner.threadId, requestId: r.target.requestId ?? null }
    }
    return r
  }

  // Level 7: exactly one open candidate that takes text.
  const candidates = levelSevenCandidates(v)
  const threadIds = [...new Set(candidates.map(r => r.thread_id))]
  if (threadIds.length === 1) {
    if (v.s.alwaysAsk) return picker(v, '10', 'always_ask', content, { preselect: threadIds[0] })
    const r = inThread(v, threadIds[0], content, { via: '7' })
    if (r.target.kind === 'request' || r.target.kind === 'thread') {
      r.holdMs = HOLD_MS
      const reason = r.receipt?.reason === 'oldest_question' ? 'oldest_question'
        : candidates.every(c => requestClass(c) === 'soft') ? 'only_soft_question' : 'only_open_question'
      r.receipt = { style: 'hold', reason, threadId: threadIds[0], requestId: r.target.requestId ?? null }
    }
    return r
  }

  // Level 10: nothing certain → park and ask. 'none' heads the picker with "no thread is waiting for you", so it
  // only fits when nothing at all is open: an open approval or plan (never a text target) still waits for the user.
  const waiting = candidates.length > 0 || v.open.some(r => requestClass(r) !== 'secret' && threadUsable(v.threads.get(r.thread_id)))
  return picker(v, '10', waiting ? 'ambiguous' : 'none', content)
}

function latest(list, key) {
  let best = null
  for (const p of list) if (!best || key(p) > key(best)) best = p
  return best
}

function activeCapture(v) {
  return latest(v.active.filter(p => p.kind === 'capture'), p => p.expires_at ?? 0)
}

function isDuplicate(v, msg, content) {
  const folded = foldText(content.text)
  if (!folded) return false
  const replyMid = msg.reply_to_message?.message_id ?? null
  return (v.s.recentInbound ?? []).some(r =>
    r.message_id !== msg.message_id &&
    r.message_id < msg.message_id &&
    Math.abs(content.date - r.date) <= DUPLICATE_WINDOW_MS &&
    (r.reply_to_mid ?? null) === replyMid &&
    foldText(r.text) === folded)
}

/**
 * The conversation partner (who the next message is for when the user just writes): the thread of the newest card
 * in the chat (a request or a result, loud or silent), or the thread the user wrote to last, whichever is newer,
 * within 30 min. Another thread whose card came within 2 min before the newest one, while the user has not written
 * to anyone since, makes it unclear: `clash` lists those threads. Archived and deleted threads never count.
 * @param {RouterSnapshot} snapshot
 * @returns {{ threadId: string, since: number, via: 'card'|'focus', clash: string[] }|null}
 */
export function conversationPartner(snapshot) {
  return partnerOf(view(snapshot))
}

function partnerOf(v) {
  const usable = id => {
    const t = id ? v.threads.get(id) : null
    return threadUsable(t) && !t.archived
  }
  const f = v.s.focus
  const focus = f?.thread_id && Number.isFinite(f.set_at) && v.now - f.set_at <= PARTNER_TTL_MS && usable(f.thread_id) ? f : null
  const cards = (v.s.recentCards ?? [])
    .filter(c => usable(c?.thread_id) && Number.isFinite(c.at) && v.now - c.at <= PARTNER_TTL_MS)
    .sort((a, b) => b.at - a.at || (b.message_id ?? 0) - (a.message_id ?? 0))
  const card = cards[0] ?? null
  if (focus && (!card || focus.set_at >= card.at)) return { threadId: focus.thread_id, since: focus.set_at, via: 'focus', clash: [] }
  if (!card) return null
  const clash = [...new Set(cards
    .filter(c => c.thread_id !== card.thread_id && card.at - c.at <= PARTNER_CLASH_MS && (!focus || c.at > focus.set_at))
    .map(c => c.thread_id))]
  return { threadId: card.thread_id, since: card.at, via: 'card', clash }
}

/** Level 7 candidates: open hard questions ≤ 24 h, and soft questions ≤ 30 min that are the newest loud bot message. */
function levelSevenCandidates(v) {
  const last = v.s.lastLoud
  return v.open.filter(r => {
    const t = v.threads.get(r.thread_id)
    if (!threadUsable(t) || t.archived) return false
    const cls = requestClass(r)
    if (cls === 'question') return v.now - r.created_at <= HARD_QUESTION_MAX_AGE_MS
    if (cls === 'soft') {
      if (v.now - r.created_at > SOFT_QUESTION_WINDOW_MS || !last) return false
      return last.request_id === r.id || (last.message_id != null && last.message_id === r.card_message_id)
    }
    return false
  })
}

/** The thread a reply points to, for command context (no request semantics). */
/** The thread whose tab (forum topic) a message was written in, or null (no tab, General, an unknown tab). */
export function topicThread(v, msg) {
  const id = msg?.message_thread_id
  if (!Number.isSafeInteger(id) || msg.is_topic_message === false) return null
  for (const t of v.threads.values()) if (t.topic_id === id && threadUsable(t)) return t.thread_id
  return null
}

function replyThread(v, reply) {
  const sent = v.sent(reply.message_id)
  if (sent?.thread_id) return sent.thread_id
  if (isFromBot(v, reply)) {
    const h = findFooterHandle(reply.text ?? reply.caption ?? '')
    const t = h ? v.byHandle.get(h) : null
    if (t && !handleReused(t, reply)) return t.thread_id
  }
  if (reply.from && v.s.owner && reply.from.id === v.s.owner.user_id) {
    return v.inbound(reply.message_id)?.target_thread ?? null
  }
  return null
}

function isFromBot(v, m) {
  if (!m?.from) return false
  return v.s.botId != null ? m.from.id === v.s.botId : !!m.from.is_bot
}

/** A handle can be re-used 30 days after release; an older card then meant another thread. */
function handleReused(thread, botMessage) {
  return thread.handle_assigned_at != null && botMessage.date != null && botMessage.date * 1000 < thread.handle_assigned_at
}

function routeReply(v, msg, reply, content, capture) {
  const sent = v.sent(reply.message_id)
  if (sent) {
    // Level 2: Telegram's ForceReply made this a reply to our "✏️ Deine Antwort" message.
    if (sent.kind === 'force_reply' && capture && capture.force_reply_mid === reply.message_id) {
      return routeCapture(v, capture, content)
    }
    if (sent.thread_id) {
      // Level 3: the user chose to reply to this message.
      const withRequest = sent.kind === 'card' || sent.kind === 'force_reply'
      const req = withRequest && sent.request_id ? v.request(sent.request_id) : null
      return inThread(v, sent.thread_id, content, {
        via: '3', request: req, onCard: sent.kind === 'card' && !!req,
        captureMode: sent.kind === 'force_reply' ? 'answer' : null,
      })
    }
    return null // overview or thread-less info: no routing signal
  }
  if (isFromBot(v, reply)) {
    // Level 3b: our message, but no longer in the index (older than 90 days or state lost).
    const h = findFooterHandle(reply.text ?? reply.caption ?? '')
    if (!h) return null
    const t = v.byHandle.get(h)
    if (!t || handleReused(t, reply)) return picker(v, '3b', 'stale_handle', content)
    return inThread(v, t.thread_id, content, { via: '3b' })
  }
  if (reply.from && v.s.owner && reply.from.id === v.s.owner.user_id) {
    // Level 3c: a reply to the user's own earlier message goes where that one went.
    const ref = v.inbound(reply.message_id)
    if (ref?.target_thread) return inThread(v, ref.target_thread, content, { via: '3c' })
  }
  return null
}

function routeCapture(v, capture, content) {
  const req = v.request(capture.request_id)
  if (!req) return ignore('2', 'stale_capture', { pendingInputId: capture.id })
  const mode = capture.mode ?? 'answer'
  const r = inThread(v, req.thread_id, content, { via: '2', request: req, onCard: false, captureMode: mode })
  if (r.target.kind === 'request') r.target.pendingInputId = capture.id
  // 5.2 level 2 exception: the capture's card is no longer the newest open card in the chat →
  // a new card arrived in between, so the user might mean that one: 5 s with receipt.
  const newest = latest(v.open.filter(o => o.card_message_id != null && requestClass(o) !== 'secret'), o => o.card_message_id)
  if (r.target.kind === 'request' && newest && newest.id !== req.id) {
    r.holdMs = HOLD_MS
    r.receipt = { style: 'hold', reason: 'not_newest_card', threadId: req.thread_id, requestId: req.id }
  }
  return r
}

/** @returns {{known:boolean, result:RouteResult}|null} */
function routePrefix(v, prefix, content) {
  const stripped = { ...content, text: prefix.rest }
  if (prefix.type === 'handle') {
    const t = v.byHandle.get(prefix.handle)
    if (!t) return { known: false, result: picker(v, '5', 'unknown_handle', content) }
    if (!prefix.rest && !content.media.length) return { known: true, result: ignore('5', 'empty_after_prefix', { threadId: t.thread_id }) }
    return { known: true, result: inThread(v, t.thread_id, stripped, { via: '5' }) }
  }
  // "@alias": the project's threads; one usable thread → it, several → picker for that project.
  const want = foldText(prefix.alias).replace(/ /g, '')
  const matches = [...v.threads.values()].filter(t => {
    if (!threadUsable(t)) return false
    return [t.project_alias, t.project_title].some(n => n && foldText(n).replace(/ /g, '') === want)
  })
  if (!matches.length) return null // an ordinary "@someone" mention, not a prefix
  const live = matches.filter(t => !t.archived)
  if (live.length === 1) {
    if (!prefix.rest && !content.media.length) return { known: true, result: ignore('5', 'empty_after_prefix', { threadId: live[0].thread_id }) }
    return { known: true, result: inThread(v, live[0].thread_id, stripped, { via: '5' }) }
  }
  const projectId = matches[0].project_id ?? null
  const recent = latest(live, t => Math.max(t.last_activity_at ?? 0, t.last_in_at ?? 0, t.last_loud_out_at ?? 0))
  return { known: true, result: picker(v, '5', 'project', stripped, { projectId, preselect: recent?.thread_id ?? null }) }
}

/** 5.1 rule 4: an edit replaces the content while it waits; after sending nothing is re-run. */
function routeEdit(v, msg, content) {
  const bundle = v.active.find(p => (p.kind === 'hold' || p.kind === 'parked') && Array.isArray(p.message_ids) && p.message_ids.includes(msg.message_id))
  if (bundle) {
    const kind = bundle.kind === 'hold' ? 'hold' : 'picker'
    return result('pre', { kind, pendingInputId: bundle.id, edit: true }, { content })
  }
  const ref = v.inbound(msg.message_id)
  return confirm('pre', 'edited_after_send', ref?.target_thread ?? undefined, ref?.target_request ? { requestId: ref.target_request } : {}, content)
}

// ─── Hold / park / capture state transitions (5.5) ───────────────────────────────────────────

/**
 * @typedef {{type:'timer'} | {type:'message', messageId?:number} | {type:'edit', messageId?:number}
 *   | {type:'other'} | {type:'discard'} | {type:'pick', threadId:string} | {type:'more'}
 *   | {type:'used'} | {type:'command'}} PendingEvent
 */

/**
 * Pure state machine for pending_input rows. Returns the updated row (a copy) and the effect the
 * caller must carry out. Unknown or late events return effect 'stale' and leave the row as is,
 * so a timer that fires after a tap can never send twice.
 *
 * Effects: 'commit' (send to target now) · 'joined' · 'replaced' · 'show_picker' · 'discarded'
 *   · 'deliver' (picked thread) · 'next_page' · 'nudge' · 'expired' · 'used' · 'cancelled' · 'wait' · 'stale'
 * @param {PendingInput} pending
 * @param {PendingEvent} event
 * @param {number} now
 * @returns {{pending: PendingInput, effect: string}}
 */
export function pendingStep(pending, event, now) {
  const p = { ...pending }
  const ids = m => (m != null && !(p.message_ids ?? []).includes(m) ? [...(p.message_ids ?? []), m] : p.message_ids)
  if (!isPendingActive(pending, now)) {
    if (event.type === 'timer' && ACTIVE_PENDING[pending.kind] === pending.state) {
      // Ran past expires_at without being closed: close it now.
      p.state = 'expired'
      return { pending: p, effect: 'expired' }
    }
    return { pending, effect: 'stale' }
  }
  if (p.kind === 'hold') {
    switch (event.type) {
      case 'timer':
        if (p.commit_at != null && now < p.commit_at) return { pending, effect: 'wait' }
        p.state = 'committed'
        return { pending: p, effect: 'commit' }
      case 'message':
        if (p.hold_mode === 'decision') return { pending, effect: 'stale' }
        p.message_ids = ids(event.messageId)
        // The timer restarts once, so a chatty user cannot keep a message from ever being sent.
        if (!p.restarted) { p.commit_at = now + HOLD_MS; p.restarted = true }
        p.updated_at = now
        return { pending: p, effect: 'joined' }
      case 'edit':
        return { pending: p, effect: 'replaced' }
      case 'other':
        p.kind = 'parked'; p.state = 'parked'; p.commit_at = null
        p.created_at = p.created_at ?? now; p.updated_at = now; p.expires_at = now + PARK_TTL_MS; p.nudged = false
        return { pending: p, effect: 'show_picker' }
      case 'discard':
        p.state = 'discarded'
        return { pending: p, effect: 'discarded' }
      default:
        return { pending, effect: 'stale' }
    }
  }
  if (p.kind === 'parked') {
    switch (event.type) {
      case 'message':
        p.message_ids = ids(event.messageId); p.updated_at = now
        return { pending: p, effect: 'joined' }
      case 'edit':
        return { pending: p, effect: 'replaced' }
      case 'pick':
        // The user chose, so it is sent at once (no hold).
        p.state = 'picked'; p.target_thread = event.threadId
        return { pending: p, effect: 'deliver' }
      case 'more':
        return { pending, effect: 'next_page' }
      case 'discard':
        p.state = 'discarded'
        return { pending: p, effect: 'discarded' }
      case 'timer': {
        const since = p.created_at ?? (p.expires_at != null ? p.expires_at - PARK_TTL_MS : now)
        if (!p.nudged && now - since >= PARK_NUDGE_MS) { p.nudged = true; return { pending: p, effect: 'nudge' } }
        return { pending, effect: 'wait' }
      }
      default:
        return { pending, effect: 'stale' }
    }
  }
  // capture
  switch (event.type) {
    case 'used': p.state = 'used'; return { pending: p, effect: 'used' }
    case 'command': p.state = 'cancelled'; return { pending: p, effect: 'cancelled' }
    case 'timer': return { pending, effect: 'wait' }
    default: return { pending, effect: 'stale' }
  }
}

/**
 * What the receipt offers after an inferred message was delivered (5.5 / K7):
 * queued in T3 → "↩ Zurückholen" for 2 min (queued-run.cancel); steered or started → only
 * "‚bitte ignorieren' nachschicken".
 * @param {{deliveredAt:number, queued:boolean}} delivery
 * @param {number} now
 * @returns {'recall'|'ignore_note'|null}
 */
export function undoOption({ deliveredAt, queued }, now) {
  if (now - deliveredAt > UNDO_WINDOW_MS) return null
  return queued ? 'recall' : 'ignore_note'
}
