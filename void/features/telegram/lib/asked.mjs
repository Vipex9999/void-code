// What a card asked for when the user answered it. A yes (or an answer to a question) counts only for the content the
// answered message showed: an open request can change in T3 (a plan the agent is still writing, a request whose text
// comes late), and until the changed card is on the phone, on an older copy of it, or in the 5 s before a "ja" goes
// out, the old yes must not go to the new content.
//
// How it is known which content a message showed, without keeping anything while nothing changes:
//   * askedOf(request) is a short tag of the content. Every queued card carries the tag it was rendered with (`asked`
//     in its outbox payload, never sent to Telegram).
//   * When the content changes, noteChange() writes down the messages of that request which are on the phone by then:
//     from now on they are "older" (kv `telegram:asked:<request id>`). A card that was on its way joins them when it
//     arrives (cardArrived). Every message not in the list has only ever shown the current content.
//   * An older message that is edited to the new content gets buttons with the tag (stampCard), so a tap says which of
//     the two contents was on the screen. A text reply cannot say that: on an older message it never counts.
//
// A version without this module reads the same store: it ignores the kv entry, and a tagged button is a stale one to
// it (nothing is allowed).
import crypto from 'node:crypto'
import { CB, decodeCallback } from './render.mjs'

export const ASKED_KEY = 'telegram:asked:'

const parse = value => {
  if (typeof value !== 'string') return value ?? null
  try { return JSON.parse(value) } catch { return null }
}

/**
 * The content of a request as a short tag: everything the card shows and a yes would allow. Null for requests nobody
 * answers with a card (soft questions, secrets).
 * @param {object|null} req store request row
 */
export function askedOf(req) {
  if (!req || req.source === 'soft' || req.source === 'secret' || req.kind === 'soft' || req.kind === 'secret') return null
  const s = parse(req.steps_json)
  let content
  if (Array.isArray(s)) content = ['question', s]
  else if (req.source === 'plan' || req.kind === 'plan') content = ['plan', s?.markdown ?? '']
  else {
    // Of the decisions only what the card offers: Allow, and one way to decline.
    const list = parse(req.allowed_decisions_json)
    const offers = d => !Array.isArray(list) || !list.length || list.includes(d)
    content = [
      'approval', s?.requestKind ?? req.kind ?? '', s?.command ?? '', s?.prompt ?? '', s?.reason ?? '', s?.appName ?? '', s?.cwd ?? '', s?.files ?? [],
      offers('accept'), offers('decline') ? 'decline' : offers('cancel') ? 'cancel' : '',
    ]
  }
  return crypto.createHash('sha256').update(JSON.stringify(content)).digest('base64url').slice(0, 12)
}

const read = (store, id) => store.kvGet(ASKED_KEY + Number(id), null)

/** Whether the content changed since the request came. */
export const hasChanged = (store, id) => read(store, id) !== null

/** Whether this message has shown something else than the request asks for now. */
export function isOlder(store, id, messageId) {
  return (read(store, id)?.older ?? []).includes(Number(messageId))
}

function addOlder(store, id, messageIds) {
  const older = new Set(read(store, id)?.older ?? [])
  for (const mid of messageIds) if (Number.isSafeInteger(mid)) older.add(mid)
  store.kvSet(ASKED_KEY + Number(id), { older: [...older] })
}

const cardsOf = (store, req) => [...store.listSentForRequest(req.id).filter(m => m.kind === 'card'), ...(req.card_message_id ? [{ message_id: req.card_message_id }] : [])]

/**
 * Compares a request before and after an update. When its content changed, its cards on the phone are older ones now.
 * @returns {boolean} whether the content changed
 */
export function noteChange(store, before, after) {
  if (!before || !after || askedOf(before) === askedOf(after)) return false
  addOlder(store, after.id, cardsOf(store, after).map(m => m.message_id))
  return true
}

/**
 * A card reached the phone. If its request changed while the card was on its way, it is an older one from the start.
 * @param {object} row outbox row @param {number} messageId
 * @returns {boolean} whether it shows something else than the request asks for now
 */
export function cardArrived(store, row, messageId) {
  const req = row?.request_id == null ? null : store.getRequest(row.request_id)
  const now = askedOf(req)
  if (!now || !Number.isSafeInteger(messageId)) return false
  // A row of a version that did not write the tag: nothing says what it shows, unless nothing ever changed.
  const shown = row.payload_json?.asked
  if (shown === now || (!shown && !hasChanged(store, req.id))) return false
  addOlder(store, req.id, [messageId])
  return true
}

/**
 * Cards from before this rule (0.1.16-void.9 and earlier): one that was edited because its request changed carries
 * buttons without a tag, so it counts as an older one, as does every copy sent before that edit.
 */
export function noteEarlierEdits(store) {
  for (const req of store.listOpenRequests()) {
    if (!askedOf(req)) continue
    const edit = store.latestCardEdit(req.id)
    if (!edit || edit.payload_json?.asked) continue
    const mids = cardsOf(store, req).filter(m => m.created_at === undefined ? m.message_id === edit.payload_json?.params?.message_id : m.created_at <= edit.updated_at).map(m => m.message_id)
    if (mids.length) addOlder(store, req.id, mids)
  }
}

// ---- buttons that say what they stand for ----

/** Whether a button gives something away: Allow, accepting a plan, an answer. Declining, stopping, reading on do not. */
export function answersWith(kind, choice) {
  if (kind === CB.approval || kind === CB.plan) return choice === 'accept'
  return kind === CB.question && /^(\d{1,3}:)?([ot]?\d{1,3}|next|own)$/.test(choice)
}

/** The card with the tag in every button that answers. */
export function stampCard(msg, tag) {
  const rows = msg?.reply_markup?.inline_keyboard
  if (!rows || !tag) return msg
  const stamp = b => {
    const data = decodeCallback(b?.callback_data)
    return data && answersWith(data.kind, data.choice) ? { ...b, callback_data: `${b.callback_data}.${tag}` } : b
  }
  return { ...msg, reply_markup: { ...msg.reply_markup, inline_keyboard: rows.map(row => row.map(stamp)) } }
}

/** 'accept.<tag>' → { choice: 'accept', tag }; a button without a tag has tag null. */
export function readStamp(value) {
  const s = String(value ?? '')
  const i = s.indexOf('.')
  return i < 0 ? { choice: s, tag: null } : { choice: s.slice(0, i), tag: s.slice(i + 1) }
}
